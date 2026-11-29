process.env.REDIS_ENABLED = "false";

import mongoose from "mongoose";
import Order from "../src/models/Order";
import Restaurant from "../src/models/Restaurant";
import Payout from "../src/models/Payout";
import Delivery from "../src/models/Delivery";
import User from "../src/models/User";
import { runBackfillCommissionRate } from "../src/scripts/backfillCommissionRate";
import { runSettlementCalculation, getSettlementPeriod } from "../src/controllers/payoutController";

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

async function runTests() {
    console.log("=== Running C1b Backfill & Payout Lock Test Suite ===\n");

    // 1. Backfill script: dry-run, apply (with >500 batching), idempotent re-run
    {
        const restWithCommId = new mongoose.Types.ObjectId();
        const restMissingCommId = new mongoose.Types.ObjectId();

        const paidDate = new Date("2026-01-05T12:00:00Z");
        const unpaidDate = new Date("2026-01-10T12:00:00Z");
        const paidPeriod = getSettlementPeriod(paidDate).identifier;

        // In-memory orders:
        // - 505 food orders for restWithComm (commission: 7) without commissionRate
        // - 2 food orders for restMissingComm (no commission field) without commissionRate:
        //     1 in paidPeriod (Rs 100), 1 in unpaidPeriod (Rs 250)
        // - 1 food order that already has commissionRate: 0 (must be skipped)
        // - 1 grocery order without commissionRate (must be skipped)
        const ordersDb: any[] = [];
        for (let i = 0; i < 505; i++) {
            ordersDb.push({
                _id: new mongoose.Types.ObjectId(),
                orderType: "food",
                restaurant: restWithCommId,
                items: [{ price: 100, quantity: 1 }],
                createdAt: unpaidDate
            });
        }
        ordersDb.push(
            {
                _id: new mongoose.Types.ObjectId(),
                orderType: "food",
                restaurant: restMissingCommId,
                items: [{ price: 100, quantity: 1 }],
                deliveredAt: paidDate,
                createdAt: paidDate
            },
            {
                _id: new mongoose.Types.ObjectId(),
                orderType: "food",
                restaurant: restMissingCommId,
                items: [{ price: 125, quantity: 2 }],
                deliveredAt: unpaidDate,
                createdAt: unpaidDate
            },
            {
                _id: new mongoose.Types.ObjectId(),
                orderType: "food",
                restaurant: restWithCommId,
                items: [{ price: 200, quantity: 1 }],
                commissionRate: 0,
                createdAt: unpaidDate
            },
            {
                _id: new mongoose.Types.ObjectId(),
                orderType: "grocery",
                items: [{ price: 300, quantity: 1 }],
                createdAt: unpaidDate
            }
        );

        const origRestFind = Restaurant.find;
        const origPayoutFind = Payout.find;
        const origOrderFind = Order.find;
        const origOrderBulkWrite = Order.bulkWrite;
        const origOrderCountDocuments = Order.countDocuments;

        const bulkBatches: number[] = [];

        const matchesMissingFilter = (o: any) =>
            o.orderType === "food" &&
            o.restaurant != null &&
            (o.commissionRate === undefined || o.commissionRate === null);

        (Restaurant as any).find = () => ({
            select: () => ({
                lean: () => Promise.resolve([
                    { _id: restWithCommId, name: "Spice Hub", commission: 7 },
                    { _id: restMissingCommId, name: "Legacy Dhaba" } // commission missing
                ])
            })
        });

        (Payout as any).find = () => ({
            select: () => ({
                lean: () => Promise.resolve([
                    { restaurant: restMissingCommId, periodIdentifier: paidPeriod, status: "paid" }
                ])
            })
        });

        (Order as any).find = () => ({
            select: () => ({
                lean: () => Promise.resolve(ordersDb.filter(matchesMissingFilter))
            })
        });

        (Order as any).bulkWrite = async (ops: any[]) => {
            bulkBatches.push(ops.length);
            let modified = 0;
            for (const op of ops) {
                const targetId = op.updateOne.filter._id.toString();
                const doc = ordersDb.find(o => o._id.toString() === targetId);
                if (doc && (doc.commissionRate === undefined || doc.commissionRate === null)) {
                    doc.commissionRate = op.updateOne.update.$set.commissionRate;
                    modified++;
                }
            }
            return { modifiedCount: modified };
        };

        (Order as any).countDocuments = async () => ordersDb.filter(matchesMissingFilter).length;

        try {
            // 1a. Dry run
            const drySummary = await runBackfillCommissionRate({ apply: false });
            const missingEntry = drySummary.missingCommissionRestaurants.find(
                m => m.restaurantId === restMissingCommId.toString()
            );

            report(
                "Dry run writes nothing and finds 507 food orders without commissionRate",
                drySummary.mode === "dry-run" &&
                    drySummary.ordersMatched === 507 &&
                    drySummary.ordersUpdated === 0 &&
                    bulkBatches.length === 0,
                `matched=${drySummary.ordersMatched}, batches=${bulkBatches.length}`
            );
            report(
                "Dry run reports missing-commission restaurant with 10% fallback and unpaid period stats",
                !!missingEntry &&
                    missingEntry.fallbackRate === 10 &&
                    missingEntry.unpaidOrderCount === 1 &&
                    missingEntry.unpaidItemValue === 250,
                `unpaidCount=${missingEntry?.unpaidOrderCount}, unpaidValue=${missingEntry?.unpaidItemValue}`
            );

            // 1b. Apply
            const applySummary = await runBackfillCommissionRate({ apply: true });
            const skippedZeroOrder = ordersDb.find(o => o.items?.[0]?.price === 200);
            const skippedGroceryOrder = ordersDb.find(o => o.orderType === "grocery");

            report(
                "Apply updates all 507 food orders in batches of 500 (500 + 7) and verifies 0 remaining",
                applySummary.ordersUpdated === 507 &&
                    applySummary.remainingWithoutCommissionRate === 0 &&
                    bulkBatches.length === 2 &&
                    bulkBatches[0] === 500 &&
                    bulkBatches[1] === 7,
                `batches=${JSON.stringify(bulkBatches)}, remaining=${applySummary.remainingWithoutCommissionRate}`
            );
            report(
                "Apply skips existing commissionRate (0) and grocery orders",
                skippedZeroOrder.commissionRate === 0 && skippedGroceryOrder.commissionRate === undefined
            );

            // 1c. Re-run (idempotency)
            const rerunSummary = await runBackfillCommissionRate({ apply: true });
            report(
                "Re-running apply finds 0 orders to update",
                rerunSummary.ordersMatched === 0 && rerunSummary.ordersUpdated === 0
            );
        } finally {
            (Restaurant as any).find = origRestFind;
            (Payout as any).find = origPayoutFind;
            (Order as any).find = origOrderFind;
            (Order as any).bulkWrite = origOrderBulkWrite;
            (Order as any).countDocuments = origOrderCountDocuments;
        }
    }

    // 2. Settlement: old orders keep amounts after commission change; paid & processing locked; pending > Rs 1 gets auditLog
    {
        const restPendingId = new mongoose.Types.ObjectId();
        const restProcessingId = new mongoose.Types.ObjectId();
        const restPaidId = new mongoose.Types.ObjectId();
        const restNewId = new mongoose.Types.ObjectId();
        const riderProcessingId = new mongoose.Types.ObjectId();
        const targetDate = new Date("2026-02-05T12:00:00Z");

        const origOrderFind = Order.find;
        const origRestFind = Restaurant.find;
        const origDelFind = Delivery.find;
        const origUserFind = User.find;
        const origPayoutFindOne = Payout.findOne;
        const origPayoutFindOneAndUpdate = Payout.findOneAndUpdate;
        const origWarn = console.warn;

        const warnings: string[] = [];
        const upsertCalls: Array<{ query: any; update: any }> = [];

        console.warn = (...args: any[]) => {
            warnings.push(args.join(" "));
        };

        // Suppose restPending had commission=5 when order was placed (snapshot=5), then restaurant changed to 15%
        // Old order (Rs 1000, commissionRate=5) must still charge 5% (=50, payout=950), NOT 15%!
        // And existing pending payout stored finalPayoutAmount=900 -> differs by 50 (> Rs 1) -> gets auditLog!
        const restOrders = [
            {
                orderType: "food",
                restaurant: { _id: restPendingId },
                items: [{ price: 1000, quantity: 1 }],
                commissionRate: 5,
                paymentMethod: "ONLINE"
            },
            {
                orderType: "food",
                restaurant: { _id: restProcessingId },
                items: [{ price: 500, quantity: 1 }],
                commissionRate: 10,
                paymentMethod: "ONLINE"
            },
            {
                orderType: "food",
                restaurant: { _id: restPaidId },
                items: [{ price: 500, quantity: 1 }],
                commissionRate: 10,
                paymentMethod: "ONLINE"
            },
            {
                orderType: "food",
                restaurant: { _id: restNewId },
                items: [{ price: 200, quantity: 1 }],
                commissionRate: 10,
                paymentMethod: "COD"
            },
            // Grocery order for grocery processing lock check
            {
                orderType: "grocery",
                items: [{ price: 1000, quantity: 1 }],
                paymentMethod: "COD"
            }
        ];

        (Order as any).find = () => ({
            populate: () => Promise.resolve(restOrders)
        });

        (Restaurant as any).find = () => Promise.resolve([
            { _id: restPendingId, commission: 15 }, // changed from 5 to 15!
            { _id: restProcessingId, commission: 10 },
            { _id: restPaidId, commission: 10 },
            { _id: restNewId, commission: 10 }
        ]);

        (Delivery as any).find = () => ({
            populate: () => Promise.resolve([
                { deliveryBoy: riderProcessingId, earnings: 90, order: { paymentMethod: "COD", totalAmount: 200 } }
            ])
        });

        (User as any).find = () => Promise.resolve([
            { _id: riderProcessingId }
        ]);

        (Payout as any).findOne = async (query: any) => {
            if (query.recipientType === "restaurant") {
                const id = query.restaurant?.toString();
                if (id === restPendingId.toString()) {
                    return { _id: "p1", status: "pending", finalPayoutAmount: 900 };
                }
                if (id === restProcessingId.toString()) {
                    return { _id: "p2", status: "processing", finalPayoutAmount: 400 }; // differs from 450
                }
                if (id === restPaidId.toString()) {
                    return { _id: "p3", status: "paid", finalPayoutAmount: 400 }; // differs from 450
                }
                return null; // restNewId is newly created
            }
            if (query.recipientType === "delivery") {
                return { _id: "d1", status: "processing", finalPayoutAmount: 45 }; // differs from 90
            }
            if (query.recipientType === "grocery") {
                return { _id: "g1", status: "processing", finalPayoutAmount: 700 }; // differs from 800
            }
            return null;
        };

        (Payout as any).findOneAndUpdate = async (query: any, update: any) => {
            upsertCalls.push({ query, update });
            return update;
        };

        try {
            await runSettlementCalculation(targetDate);

            const pendingUpsert = upsertCalls.find(c => c.query.restaurant?.toString() === restPendingId.toString());
            const processingUpsert = upsertCalls.find(c => c.query.restaurant?.toString() === restProcessingId.toString());
            const paidUpsert = upsertCalls.find(c => c.query.restaurant?.toString() === restPaidId.toString());
            const newUpsert = upsertCalls.find(c => c.query.restaurant?.toString() === restNewId.toString());
            const riderUpsert = upsertCalls.find(c => c.query.recipientType === "delivery");
            const groceryUpsert = upsertCalls.find(c => c.query.recipientType === "grocery");

            report(
                "Old order keeps 5% snapshot even after restaurant commission changed to 15%",
                !!pendingUpsert &&
                    pendingUpsert.update.platformCommission === 50 &&
                    pendingUpsert.update.finalPayoutAmount === 950,
                `comm=${pendingUpsert?.update.platformCommission}, payout=${pendingUpsert?.update.finalPayoutAmount}`
            );

            report(
                "Existing pending payout differing by > Rs 1 gets auditLog entry (updatedBy=System, exact note)",
                !!pendingUpsert?.update.$push?.auditLogs &&
                    pendingUpsert.update.$push.auditLogs.status === "pending" &&
                    pendingUpsert.update.$push.auditLogs.updatedBy === "System" &&
                    pendingUpsert.update.$push.auditLogs.notes === "Recalculated: ₹900 to ₹950" &&
                    !pendingUpsert.update.$setOnInsert
            );

            report(
                "Newly created payout does NOT get a Recalculated auditLog entry",
                !!newUpsert &&
                    !newUpsert.update.$push &&
                    newUpsert.update.$setOnInsert?.auditLogs?.[0]?.notes === "Settlement calculated."
            );

            report(
                "Processing & paid payouts are NOT overwritten (restaurant, delivery, grocery)",
                processingUpsert === undefined &&
                    paidUpsert === undefined &&
                    riderUpsert === undefined &&
                    groceryUpsert === undefined
            );

            report(
                "Warnings logged with restaurant id, period, and both amounts for locked payouts",
                warnings.some(w => w.includes(restProcessingId.toString()) && w.includes("450") && w.includes("400")) &&
                    warnings.some(w => w.includes(restPaidId.toString()) && w.includes("450") && w.includes("400"))
            );
        } finally {
            console.warn = origWarn;
            (Order as any).find = origOrderFind;
            (Restaurant as any).find = origRestFind;
            (Delivery as any).find = origDelFind;
            (User as any).find = origUserFind;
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
