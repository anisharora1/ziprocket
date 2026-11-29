process.env.REDIS_ENABLED = "false";

import assert from "assert";
import mongoose from "mongoose";
import { DEFAULT_COMMISSION_PERCENT } from "../src/constants";
import { validateCommission } from "../src/validators/schemas";
import Restaurant from "../src/models/Restaurant";
import Order from "../src/models/Order";
import Payout from "../src/models/Payout";
import GroceryProduct from "../src/models/GroceryProduct";
import {
    updateRestaurantStatus,
    getAllRestaurantsAdmin,
    getRestaurantById,
    getMyRestaurant
} from "../src/controllers/restaurantController";
import {
    calculateRestaurantSettlementTotals,
    runSettlementCalculation,
    getSettlementPeriod
} from "../src/controllers/payoutController";
import {
    finalizeOrderPlacement,
    finalizeMixedOrderPlacement
} from "../src/utils/orderValidation";

let passCount = 0;
let failCount = 0;

function report(name: string, passed: boolean, details?: string) {
    if (passed) {
        passCount++;
        console.log(`[PASS] ${name}${details ? ` - ${details}` : ""}`);
    } else {
        failCount++;
        console.error(`[FAIL] ${name}${details ? ` - ${details}` : ""}`);
    }
}

function createMockRes() {
    const res: any = {
        statusCode: 200,
        body: null,
        status(code: number) {
            this.statusCode = code;
            return this;
        },
        json(payload: any) {
            this.body = payload;
            return this;
        }
    };
    return res;
}

async function runTests() {
    console.log("=== Running Per-Restaurant Commission Test Suite ===\n");

    // 1. Default constant & schema checks
    {
        report(
            "DEFAULT_COMMISSION_PERCENT is 5",
            DEFAULT_COMMISSION_PERCENT === 5,
            `DEFAULT_COMMISSION_PERCENT=${DEFAULT_COMMISSION_PERCENT}`
        );

        const commPath: any = Restaurant.schema.path("commission");
        report(
            "Restaurant.commission schema has default 5, min 0, max 100",
            commPath.defaultValue === 5 &&
                commPath.options.min === 0 &&
                commPath.options.max === 100,
            `default=${commPath.defaultValue}, min=${commPath.options.min}, max=${commPath.options.max}`
        );

        const histPath: any = Restaurant.schema.path("commissionHistory");
        report(
            "Restaurant.commissionHistory schema has select: false",
            histPath.options.select === false
        );

        const orderCommPath: any = Order.schema.path("commissionRate");
        report(
            "Order.commissionRate schema is optional Number with no default",
            !!orderCommPath && orderCommPath.instance === "Number" && orderCommPath.defaultValue === undefined
        );
    }

    // 2. Validation unit checks: 0, 150, -1, "abc", 7.3 -> 7.5, 12
    {
        const r0 = validateCommission(0);
        const r150 = validateCommission(150);
        const rNeg = validateCommission(-1);
        const rAbc = validateCommission("abc");
        const r73 = validateCommission(7.3);
        const r12 = validateCommission(12);
        const rBool = validateCommission(true);
        const rEmpty = validateCommission("");

        report("validateCommission(0) -> valid, 0", r0.isValid && r0.value === 0);
        report("validateCommission(150) -> invalid", !r150.isValid);
        report("validateCommission(-1) -> invalid", !rNeg.isValid);
        report('validateCommission("abc") -> invalid', !rAbc.isValid);
        report("validateCommission(7.3) -> valid, 7.5", r73.isValid && r73.value === 7.5);
        report("validateCommission(12) -> valid, 12", r12.isValid && r12.value === 12);
        report("validateCommission(true) and empty string -> invalid", !rBool.isValid && !rEmpty.isValid);
    }

    // 3. Controller tests: updateRestaurantStatus validation, 0 persistence, history cap (20), last-5 projection, public/seller exclusion
    {
        const restId = new mongoose.Types.ObjectId().toString();
        const adminId = new mongoose.Types.ObjectId();
        const store: any = {
            _id: restId,
            name: "Test Kitchen",
            commission: 5,
            availabilityStatus: "open",
            isActive: true,
            commissionHistory: [] as any[]
        };

        const origFindById = Restaurant.findById;
        const origFindByIdAndUpdate = Restaurant.findByIdAndUpdate;
        const origFind = Restaurant.find;
        const origFindOne = Restaurant.findOne;

        (Restaurant as any).findById = (id: any) => ({
            select: (_sel: string) => Promise.resolve(id === restId ? { ...store } : null),
            populate: () => ({
                lean: () => Promise.resolve({
                    _id: store._id,
                    name: store.name,
                    commission: store.commission,
                    availabilityStatus: store.availabilityStatus,
                    isActive: store.isActive
                })
            })
        });

        (Restaurant as any).findByIdAndUpdate = (_id: any, update: any) => {
            if (update.$set) {
                Object.assign(store, update.$set);
            }
            if (update.$push?.commissionHistory?.$each) {
                store.commissionHistory.push(...update.$push.commissionHistory.$each);
                if (typeof update.$push.commissionHistory.$slice === "number") {
                    store.commissionHistory = store.commissionHistory.slice(update.$push.commissionHistory.$slice);
                }
            }
            const doc = {
                ...store,
                toObject: () => ({ ...store, commissionHistory: [...store.commissionHistory] })
            };
            return {
                select: () => ({
                    populate: () => Promise.resolve(doc)
                })
            };
        };

        (Restaurant as any).find = () => ({
            select: () => ({
                sort: () => ({
                    lean: () => Promise.resolve([{ ...store, commissionHistory: [...store.commissionHistory] }])
                })
            })
        });

        (Restaurant as any).findOne = () => ({
            populate: () => Promise.resolve({
                toObject: () => ({
                    _id: store._id,
                    name: store.name,
                    commission: store.commission,
                    availabilityStatus: store.availabilityStatus,
                    isActive: store.isActive
                })
            })
        });

        try {
            // Invalid inputs return 400
            for (const badVal of [150, -1, "abc"]) {
                const req: any = { params: { id: restId }, body: { commission: badVal }, user: { _id: adminId } };
                const res = createMockRes();
                await updateRestaurantStatus(req, res);
                report(`PATCH status rejects ${JSON.stringify(badVal)} with 400`, res.statusCode === 400 && !res.body.success);
            }

            // Set to 0 and read back as 0
            {
                const req: any = { params: { id: restId }, body: { commission: 0, note: "Promo zero" }, user: { _id: adminId } };
                const res = createMockRes();
                await updateRestaurantStatus(req, res);
                report(
                    "Set commission to 0 and read back as 0",
                    res.statusCode === 200 && res.body.restaurant.commission === 0 && store.commission === 0 && store.commissionHistory.length === 1,
                    `commission=${res.body.restaurant.commission}, historyCount=${store.commissionHistory.length}`
                );
            }

            // Unchanged value (0 again) does NOT create a history entry
            {
                const req: any = { params: { id: restId }, body: { commission: 0, note: "No change" }, user: { _id: adminId } };
                const res = createMockRes();
                await updateRestaurantStatus(req, res);
                report(
                    "Unchanged commission does NOT push history entry",
                    res.statusCode === 200 && store.commissionHistory.length === 1
                );
            }

            // 7.3 rounds to 7.5
            {
                const req: any = { params: { id: restId }, body: { commission: 7.3 }, user: { _id: adminId } };
                const res = createMockRes();
                await updateRestaurantStatus(req, res);
                report(
                    "7.3 rounds to 7.5 and creates history entry",
                    res.statusCode === 200 && res.body.restaurant.commission === 7.5 && store.commissionHistory.length === 2
                );
            }

            // 12 accepted
            {
                const req: any = { params: { id: restId }, body: { commission: 12 }, user: { _id: adminId } };
                const res = createMockRes();
                await updateRestaurantStatus(req, res);
                report(
                    "12 accepted and creates history entry",
                    res.statusCode === 200 && res.body.restaurant.commission === 12 && store.commissionHistory.length === 3
                );
            }

            // Push 22 more changes -> capped at 20, admin list & update return last 5
            for (let i = 1; i <= 22; i++) {
                const nextRate = (i % 20) + 1; // always changes
                const req: any = { params: { id: restId }, body: { commission: nextRate, note: `Change ${i}` }, user: { _id: adminId } };
                const res = createMockRes();
                await updateRestaurantStatus(req, res);
                if (i === 22) {
                    report(
                        "History capped at 20 entries and update response returns last 5",
                        store.commissionHistory.length === 20 && res.body.restaurant.commissionHistory.length === 5,
                        `stored=${store.commissionHistory.length}, returned=${res.body.restaurant.commissionHistory.length}`
                    );
                }
            }

            // Admin list returns last 5 entries
            {
                const res = createMockRes();
                await getAllRestaurantsAdmin({} as any, res);
                report(
                    "Admin restaurant list returns last 5 commissionHistory entries",
                    res.statusCode === 200 && res.body.restaurants[0].commissionHistory.length === 5
                );
            }

            // Public & seller endpoints do NOT return commissionHistory
            {
                const pubRes = createMockRes();
                await getRestaurantById({ params: { id: restId } } as any, pubRes);
                const sellerRes = createMockRes();
                await getMyRestaurant({ user: { _id: adminId } } as any, sellerRes);
                report(
                    "Public and seller endpoints exclude commissionHistory",
                    pubRes.body.restaurant.commissionHistory === undefined &&
                        sellerRes.body.restaurant.commissionHistory === undefined
                );
            }
        } finally {
            (Restaurant as any).findById = origFindById;
            (Restaurant as any).findByIdAndUpdate = origFindByIdAndUpdate;
            (Restaurant as any).find = origFind;
            (Restaurant as any).findOne = origFindOne;
        }
    }

    // 4. Order snapshot tests: COD & ONLINE (verify-payment), single & mixed, food gets snapshot, grocery gets none
    {
        const restId = new mongoose.Types.ObjectId();
        let currentRestCommission: number | undefined = 5;
        const savedOrders: any[] = [];

        const origFindById = Restaurant.findById;
        const origBulkWrite = GroceryProduct.bulkWrite;
        const origOrderSave = Order.prototype.save;

        (Restaurant as any).findById = () => ({
            select: () => ({
                lean: () => Promise.resolve(
                    currentRestCommission === undefined ? { _id: restId } : { _id: restId, commission: currentRestCommission }
                )
            })
        });
        (GroceryProduct as any).bulkWrite = async (ops: any[]) => ({ modifiedCount: ops.length });
        (Order.prototype as any).save = async function () {
            savedOrders.push(this.toObject());
            return this;
        };

        try {
            const baseAddr = { fullAddress: "Test Street", lat: 26.1, lng: 85.1 };
            const userId = new mongoose.Types.ObjectId();

            // Place COD food order at 5%
            const order1 = await finalizeOrderPlacement({
                user: userId,
                restaurant: restId,
                orderType: "food",
                items: [{ menuItem: new mongoose.Types.ObjectId(), quantity: 2, price: 100 }],
                itemTotal: 200,
                totalAmount: 220,
                deliveryCharge: 20,
                paymentMethod: "COD",
                distance: 2,
                address: baseAddr
            });

            // Change restaurant commission to 8%
            currentRestCommission = 8;

            // Place ONLINE (verify-payment) food order at 8%
            const order2 = await finalizeOrderPlacement({
                user: userId,
                restaurant: restId,
                orderType: "food",
                items: [{ menuItem: new mongoose.Types.ObjectId(), quantity: 1, price: 250 }],
                itemTotal: 250,
                totalAmount: 270,
                deliveryCharge: 20,
                paymentMethod: "ONLINE",
                paymentStatus: "paid",
                distance: 2,
                address: baseAddr
            });

            // Place mixed order at 8% -> foodOrder gets 8, groceryOrder gets undefined
            const mixed = await finalizeMixedOrderPlacement({
                user: userId,
                restaurant: restId,
                foodItems: [{ menuItem: new mongoose.Types.ObjectId(), quantity: 1, price: 300 }],
                groceryItems: [{ groceryItem: new mongoose.Types.ObjectId(), quantity: 2, price: 100 }],
                foodItemTotal: 300,
                groceryItemTotal: 200,
                totalAmount: 525,
                deliveryCharge: 20,
                multiVendorFee: 5,
                paymentMethod: "COD",
                foodDistance: 2,
                groceryDistance: 3,
                address: baseAddr
            });

            // Place single grocery order -> commissionRate is undefined
            const grocOrder = await finalizeOrderPlacement({
                user: userId,
                orderType: "grocery",
                items: [{ groceryItem: new mongoose.Types.ObjectId(), quantity: 1, price: 150 }],
                itemTotal: 150,
                totalAmount: 170,
                deliveryCharge: 20,
                paymentMethod: "COD",
                distance: 2,
                address: baseAddr
            });

            report(
                "Order snapshots: 5% then 8% on food orders, none on grocery/mixed-grocery",
                order1.commissionRate === 5 &&
                    order2.commissionRate === 8 &&
                    mixed.foodOrder.commissionRate === 8 &&
                    mixed.groceryOrder.commissionRate === undefined &&
                    grocOrder.commissionRate === undefined,
                `o1=${order1.commissionRate}, o2=${order2.commissionRate}, mixedFood=${mixed.foodOrder.commissionRate}, mixedGroc=${mixed.groceryOrder.commissionRate}, groc=${grocOrder.commissionRate}`
            );
        } finally {
            (Restaurant as any).findById = origFindById;
            (GroceryProduct as any).bulkWrite = origBulkWrite;
            (Order.prototype as any).save = origOrderSave;
        }
    }

    // 5. Settlement calculation unit tests
    {
        // Order 1: Rs 200 at 5% (= 10), Order 2: Rs 250 at 8% (= 20) => total 30
        const s1 = calculateRestaurantSettlementTotals([
            { items: [{ price: 100, quantity: 2 }], commissionRate: 5, paymentMethod: "COD" },
            { items: [{ price: 250, quantity: 1 }], commissionRate: 8, paymentMethod: "ONLINE" }
        ], 12);
        report(
            "Settlement uses per-order snapshots (5% on first, 8% on second)",
            s1.totalItemRevenue === 450 && s1.platformCommission === 30 && s1.finalPayoutAmount === 420,
            `rev=${s1.totalItemRevenue}, comm=${s1.platformCommission}, payout=${s1.finalPayoutAmount}`
        );

        // Old order without commissionRate uses restaurant's current rate (8%)
        const s2 = calculateRestaurantSettlementTotals([
            { items: [{ price: 100, quantity: 1 }], paymentMethod: "COD" }
        ], 8);
        report(
            "Old order without commissionRate falls back to restaurant's current rate",
            s2.platformCommission === 8 && s2.finalPayoutAmount === 92
        );

        // Restaurant without commission field uses DEFAULT_COMMISSION_PERCENT (5%)
        const s3 = calculateRestaurantSettlementTotals([
            { items: [{ price: 200, quantity: 1 }], paymentMethod: "COD" }
        ], undefined);
        report(
            "Restaurant without commission field falls back to DEFAULT_COMMISSION_PERCENT (5%)",
            s3.platformCommission === 10 && s3.finalPayoutAmount === 190
        );

        // Rounding happens once after summing: 105 * 5% (5.25) + 105 * 5% (5.25) = 10.5 -> 11 (not 5 + 5 = 10)
        const s4 = calculateRestaurantSettlementTotals([
            { items: [{ price: 105, quantity: 1 }], commissionRate: 5, paymentMethod: "COD" },
            { items: [{ price: 105, quantity: 1 }], commissionRate: 5, paymentMethod: "COD" }
        ], 5);
        report(
            "Settlement sums unrounded per-order commissions then rounds once",
            s4.platformCommission === 11
        );
    }

    // 6. Full runSettlementCalculation integration test (mixed order food-only, paid payout untouched, grocery 20% unchanged)
    {
        const rest1Id = new mongoose.Types.ObjectId();
        const restPaidId = new mongoose.Types.ObjectId();
        const targetDate = new Date("2026-02-02T12:00:00Z");
        const { identifier } = getSettlementPeriod(targetDate);

        const origOrderFind = Order.find;
        const origRestFind = Restaurant.find;
        const origDelFind = require("../src/models/Delivery").default.find;
        const origUserFind = require("../src/models/User").default.find;
        const origPayoutFindOne = Payout.findOne;
        const origPayoutFindOneAndUpdate = Payout.findOneAndUpdate;

        const upserts: any[] = [];

        (Order as any).find = () => ({
            populate: () => Promise.resolve([
                // Food order of a mixed group for rest1 (food items = 300 at 5% = 15)
                {
                    orderType: "food",
                    groupRole: "food",
                    restaurant: { _id: rest1Id },
                    items: [{ price: 150, quantity: 2 }],
                    commissionRate: 5,
                    paymentMethod: "COD"
                },
                // Grocery sibling of mixed group (must NOT be charged to restaurant)
                {
                    orderType: "grocery",
                    groupRole: "grocery",
                    items: [{ price: 500, quantity: 1 }],
                    paymentMethod: "COD"
                },
                // Order for restPaid (whose payout is already "paid")
                {
                    orderType: "food",
                    restaurant: { _id: restPaidId },
                    items: [{ price: 1000, quantity: 1 }],
                    commissionRate: 10,
                    paymentMethod: "ONLINE"
                }
            ])
        });

        (Restaurant as any).find = () => Promise.resolve([
            { _id: rest1Id, commission: 8 },
            { _id: restPaidId, commission: 10 }
        ]);
        require("../src/models/Delivery").default.find = () => ({ populate: () => Promise.resolve([]) });
        require("../src/models/User").default.find = () => Promise.resolve([]);

        (Payout as any).findOne = (query: any) => {
            if (query.recipientType === "restaurant" && query.restaurant?.toString() === restPaidId.toString()) {
                return Promise.resolve({ _id: "paid-id", status: "paid", finalPayoutAmount: 900 });
            }
            return Promise.resolve(null);
        };

        (Payout as any).findOneAndUpdate = (query: any, update: any) => {
            upserts.push({ query, update });
            return Promise.resolve(update);
        };

        try {
            await runSettlementCalculation(targetDate);

            const rest1Upsert = upserts.find(u => u.query.restaurant?.toString() === rest1Id.toString());
            const paidUpsert = upserts.find(u => u.query.restaurant?.toString() === restPaidId.toString());
            const groceryUpsert = upserts.find(u => u.query.recipientType === "grocery");

            report(
                "Mixed order charges restaurant on food items only (300 * 5% = 15)",
                !!rest1Upsert &&
                    rest1Upsert.update.totalRevenue === 300 &&
                    rest1Upsert.update.platformCommission === 15 &&
                    rest1Upsert.update.finalPayoutAmount === 285
            );
            report("Already paid payout is NOT touched", paidUpsert === undefined);
            report(
                "Grocery 20% profit logic is unchanged (500 * 20% = 100)",
                !!groceryUpsert &&
                    groceryUpsert.update.totalRevenue === 500 &&
                    groceryUpsert.update.platformCommission === 100 &&
                    groceryUpsert.update.finalPayoutAmount === 400
            );
        } finally {
            (Order as any).find = origOrderFind;
            (Restaurant as any).find = origRestFind;
            require("../src/models/Delivery").default.find = origDelFind;
            require("../src/models/User").default.find = origUserFind;
            (Payout as any).findOne = origPayoutFindOne;
            (Payout as any).findOneAndUpdate = origPayoutFindOneAndUpdate;
        }
    }

    console.log(`\n=== Test Summary: ${passCount} passed, ${failCount} failed ===`);
    if (failCount > 0) process.exit(1);
}

runTests().catch(err => {
    console.error("Test suite crashed:", err);
    process.exit(1);
});
