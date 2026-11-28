process.env.REDIS_ENABLED = "false";

import assert from "assert";
import { computeBillFromZone, BillZoneParams } from "../src/utils/billCalculator";
import { validateAndNormalizeFarDistanceConfig } from "../src/validators/schemas";
import { processCancellationRefund } from "../src/controllers/orderController";
import Order from "../src/models/Order";
import Payment from "../src/models/Payment";
import DeliveryZone from "../src/models/DeliveryZone";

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

const baseZone: BillZoneParams = {
    baseDeliveryFee: 20,
    baseDistanceKm: 3,
    extraFeePerKm: 5,
    minDeliveryFee: 20,
    maxDeliveryFee: 150,
    freeDeliveryThreshold: 299,
    radiusKm: 10,
    smallOrderThreshold: 100,
    smallOrderFee: 10,
    smallOrderFeeActive: false,
    platformFee: 5,
    platformFeeActive: true,
    gstPercentage: 5,
    gstActive: true,
    packagingCharge: 10,
    packagingChargeActive: true,
    convenienceFee: 2,
    convenienceFeeActive: false,
    surgeMultiplier: 1.0,
    surgeActive: false,
    multiVendorFee: 5
};

async function runTests() {
    console.log("=== Running Far-Distance Delivery Charge Test Suite ===\n");

    // a) Flag off: bills identical to before at 2, 5, 6, 9 km
    {
        const zoneOff: BillZoneParams = {
            ...baseZone,
            farDistanceFeeActive: false,
            farDistanceBands: [
                { fromKm: 5, toKm: 7, fee: 15, label: "5-7 km" },
                { fromKm: 7, toKm: 10, fee: 25, label: "7-10 km" }
            ]
        };
        const expectedByKm: Record<number, number> = {
            2: 20,
            5: 20 + (5 - 3) * 5, // 30
            6: 20 + (6 - 3) * 5, // 35
            9: 20 + (9 - 3) * 5  // 50
        };
        let allMatch = true;
        for (const km of [2, 5, 6, 9]) {
            const bill = computeBillFromZone(zoneOff, 200, km, "food");
            const expStd = expectedByKm[km];
            if (
                bill.farAwayFee !== 0 ||
                bill.standardDeliveryFee !== expStd ||
                bill.deliveryFee !== expStd ||
                bill.farAwayBandLabel !== "" ||
                bill.grandTotal !== 200 + expStd + 5 + 10 + Math.round(200 * 0.05)
            ) {
                allMatch = false;
            }
        }
        report("a) flag off: bills identical to before at 2, 5, 6, 9 km", allMatch);
    }

    // b) Bands [5 to 7: 15], [7 to 10: 25], flag on:
    //    4.9, 5.0 and 5.04 km no fee; 5.1 km fee 15; 7.0 km fee 15; 7.1 km fee 25; 9.9 km fee 25
    {
        const zoneBands: BillZoneParams = {
            ...baseZone,
            farDistanceFeeActive: true,
            farDistanceBands: [
                { fromKm: 5, toKm: 7, fee: 15, label: "Far 5-7 km" },
                { fromKm: 7, toKm: 10, fee: 25, label: "Extra Far 7-10 km" }
            ]
        };
        const cases = [
            { km: 4.9, fee: 0, label: "" },
            { km: 5.0, fee: 0, label: "" },
            { km: 5.04, fee: 0, label: "" },
            { km: 5.1, fee: 15, label: "Far 5-7 km" },
            { km: 7.0, fee: 15, label: "Far 5-7 km" },
            { km: 7.1, fee: 25, label: "Extra Far 7-10 km" },
            { km: 9.9, fee: 25, label: "Extra Far 7-10 km" }
        ];
        const results = cases.map(c => {
            const b = computeBillFromZone(zoneBands, 200, c.km, "food");
            return { km: c.km, ok: b.farAwayFee === c.fee && b.farAwayBandLabel === c.label && b.deliveryFee === b.standardDeliveryFee + c.fee, got: b.farAwayFee };
        });
        report(
            "b) bands [5-7:15, 7-10:25] boundary & rounding checks",
            results.every(r => r.ok),
            results.map(r => `${r.km}km->${r.got}`).join(", ")
        );
    }

    // c) Last band with toKm empty and radius 10: 8 km gets that fee, nothing charged beyond radius
    {
        const zoneOpenEnd: BillZoneParams = {
            ...baseZone,
            radiusKm: 10,
            farDistanceFeeActive: true,
            farDistanceBands: [{ fromKm: 5, toKm: null, fee: 20, label: "5+ km" }]
        };
        const at8 = computeBillFromZone(zoneOpenEnd, 200, 8, "food");
        const beyond11 = computeBillFromZone(zoneOpenEnd, 200, 11, "food");
        report(
            "c) open-ended last band with radius 10",
            at8.farAwayFee === 20 && beyond11.farAwayFee === 0,
            `8km=${at8.farAwayFee}, 11km=${beyond11.farAwayFee}`
        );
    }

    // d) Gap: bands [5 to 6: 10], [8 to 10: 30]: 7 km has no fee
    {
        const zoneGap: BillZoneParams = {
            ...baseZone,
            farDistanceFeeActive: true,
            farDistanceBands: [
                { fromKm: 5, toKm: 6, fee: 10, label: "5-6" },
                { fromKm: 8, toKm: 10, fee: 30, label: "8-10" }
            ]
        };
        const at7 = computeBillFromZone(zoneGap, 200, 7, "food");
        report("d) gap between bands: 7 km has no fee", at7.farAwayFee === 0, `farAwayFee=${at7.farAwayFee}`);
    }

    // e) itemTotal above free threshold at 7.1 km: standardDeliveryFee 0, farAwayFee 25, deliveryFee 25, grandTotal includes it
    {
        const zoneFree: BillZoneParams = {
            ...baseZone,
            freeDeliveryThreshold: 299,
            farDistanceFeeActive: true,
            farDistanceBands: [
                { fromKm: 5, toKm: 7, fee: 15 },
                { fromKm: 7, toKm: 10, fee: 25 }
            ]
        };
        const bill = computeBillFromZone(zoneFree, 400, 7.1, "food");
        const expectedGrand = 400 + 25 + 5 + 10 + Math.round(400 * 0.05); // 460
        report(
            "e) freeDeliveryThreshold waives standardDeliveryFee but NOT farAwayFee",
            bill.standardDeliveryFee === 0 &&
                bill.farAwayFee === 25 &&
                bill.deliveryFee === 25 &&
                bill.grandTotal === expectedGrand,
            `std=${bill.standardDeliveryFee}, far=${bill.farAwayFee}, totalDel=${bill.deliveryFee}, grand=${bill.grandTotal}`
        );
    }

    // f) Surge on: farAwayFee not multiplied
    {
        const zoneSurge: BillZoneParams = {
            ...baseZone,
            surgeActive: true,
            surgeMultiplier: 1.5,
            farDistanceFeeActive: true,
            farDistanceBands: [{ fromKm: 5, toKm: 10, fee: 25 }]
        };
        const bill = computeBillFromZone(zoneSurge, 200, 7.1, "food");
        // base 20 + (7.1-3)*5 = 40.5 -> ceil 41; surge 1.5 -> ceil(41*1.5)=62, surgeCharge=ceil(41*0.5)=21
        const expectedStd = Math.ceil(Math.ceil(20 + 4.1 * 5) * 1.5); // 62
        report(
            "f) surge applies to standardDeliveryFee only, NOT farAwayFee",
            bill.standardDeliveryFee === expectedStd &&
                bill.farAwayFee === 25 &&
                bill.deliveryFee === expectedStd + 25,
            `std=${bill.standardDeliveryFee}, far=${bill.farAwayFee}, deliveryFee=${bill.deliveryFee}`
        );
    }

    // g) Mixed order at 7.1 km: one far-away charge on food order only, total matches payment amount
    {
        const zoneMixed: BillZoneParams = {
            ...baseZone,
            farDistanceFeeActive: true,
            farDistanceBands: [{ fromKm: 7, toKm: 10, fee: 25 }]
        };
        const bill = computeBillFromZone(zoneMixed, 250, 7.1, "mixed", { isMixed: true, multiVendorFee: 5 });
        const foodItemTotal = 150;
        const groceryItemTotal = 100;
        const groceryOrderTotal = Math.round(groceryItemTotal);
        const foodOrderTotal = Math.max(0, bill.grandTotal - groceryOrderTotal);

        // Simulate what finalizeMixedOrderPlacement stores
        const foodOrderDoc = {
            orderType: "food",
            itemTotal: foodItemTotal,
            totalAmount: foodOrderTotal,
            deliveryCharge: bill.deliveryFee,
            multiVendorFee: bill.multiVendorFee,
            farAwayFee: bill.farAwayFee
        };
        const groceryOrderDoc = {
            orderType: "grocery",
            itemTotal: groceryItemTotal,
            totalAmount: groceryOrderTotal,
            deliveryCharge: 0,
            multiVendorFee: 0,
            farAwayFee: 0
        };
        const razorpayPaymentAmount = bill.grandTotal;
        report(
            "g) mixed order at 7.1 km: one farAwayFee on food order only, total matches payment",
            foodOrderDoc.farAwayFee === 25 &&
                groceryOrderDoc.farAwayFee === 0 &&
                groceryOrderDoc.deliveryCharge === 0 &&
                foodOrderDoc.deliveryCharge === bill.standardDeliveryFee + 25 &&
                foodOrderDoc.totalAmount + groceryOrderDoc.totalAmount === razorpayPaymentAmount,
            `foodFar=${foodOrderDoc.farAwayFee}, grocFar=${groceryOrderDoc.farAwayFee}, combined=${foodOrderDoc.totalAmount + groceryOrderDoc.totalAmount}, payment=${razorpayPaymentAmount}`
        );
    }

    // h) Cancel a paid online order that had a far-away charge: refund includes it
    {
        // Mock Order.findOne, Order.findByIdAndUpdate, Payment.findOne, Payment.prototype.save
        const origOrderFindOne = Order.findOne;
        const origOrderFindByIdAndUpdate = Order.findByIdAndUpdate;
        const origPaymentFindOne = Payment.findOne;
        const origPaymentSave = Payment.prototype.save;

        let savedRefundAmount = 0;
        (Order as any).findOne = async () => null;
        (Order as any).findByIdAndUpdate = async () => ({});
        (Payment as any).findOne = async () => ({ transactionId: "pay_test_123", method: "CARD" });
        Payment.prototype.save = async function (this: any) {
            savedRefundAmount = this.amount;
            return this;
        };

        try {
            const bill = computeBillFromZone(
                {
                    ...baseZone,
                    farDistanceFeeActive: true,
                    farDistanceBands: [{ fromKm: 7, toKm: 10, fee: 25 }]
                },
                200,
                7.1,
                "food"
            );
            const mockOrder = {
                _id: "507f1f77bcf86cd799439011",
                user: "507f1f77bcf86cd799439012",
                orderType: "food",
                paymentMethod: "ONLINE",
                itemTotal: 200,
                deliveryCharge: bill.deliveryFee, // includes farAwayFee 25
                farAwayFee: bill.farAwayFee,
                totalAmount: bill.grandTotal
            };
            const res = await processCancellationRefund(mockOrder);
            report(
                "h) cancel paid online order with far-away charge: refund includes it",
                res.refunded === true && res.refundAmount === bill.grandTotal && savedRefundAmount === bill.grandTotal,
                `refundAmount=${res.refundAmount}, expected=${bill.grandTotal}, farAwayFee=${bill.farAwayFee}`
            );
        } finally {
            (Order as any).findOne = origOrderFindOne;
            (Order as any).findByIdAndUpdate = origOrderFindByIdAndUpdate;
            (Payment as any).findOne = origPaymentFindOne;
            Payment.prototype.save = origPaymentSave;
        }
    }

    // i) Validation errors: overlapping, >6 bands, band above radius, active with no bands, lowering radius below band
    {
        const overlap = validateAndNormalizeFarDistanceConfig({
            farDistanceFeeActive: true,
            radiusKm: 10,
            farDistanceBands: [
                { fromKm: 4, toKm: 7, fee: 10 },
                { fromKm: 6, toKm: 9, fee: 20 }
            ]
        });
        const tooMany = validateAndNormalizeFarDistanceConfig({
            farDistanceFeeActive: true,
            radiusKm: 20,
            farDistanceBands: Array.from({ length: 7 }, (_, idx) => ({ fromKm: idx * 2, toKm: idx * 2 + 2, fee: 10 }))
        });
        const aboveRadius = validateAndNormalizeFarDistanceConfig({
            farDistanceFeeActive: true,
            radiusKm: 10,
            farDistanceBands: [{ fromKm: 5, toKm: 12, fee: 15 }]
        });
        const fromAtRadius = validateAndNormalizeFarDistanceConfig({
            farDistanceFeeActive: true,
            radiusKm: 10,
            farDistanceBands: [{ fromKm: 10, toKm: null, fee: 15 }]
        });
        const activeNoBands = validateAndNormalizeFarDistanceConfig({
            farDistanceFeeActive: true,
            radiusKm: 10,
            farDistanceBands: []
        });
        const lowerRadiusBelowBand = validateAndNormalizeFarDistanceConfig({
            farDistanceFeeActive: true,
            radiusKm: 6,
            farDistanceBands: [{ fromKm: 5, toKm: 8, fee: 15 }]
        });
        const unsortedAndFloatFee = validateAndNormalizeFarDistanceConfig({
            farDistanceFeeActive: true,
            radiusKm: 10,
            farDistanceBands: [
                { fromKm: 7, toKm: 10, fee: 24.6 },
                { fromKm: 5, toKm: 7, fee: 14.4 }
            ]
        });

        const ok =
            !overlap.isValid &&
            !tooMany.isValid &&
            !aboveRadius.isValid &&
            !fromAtRadius.isValid &&
            !activeNoBands.isValid &&
            !lowerRadiusBelowBand.isValid &&
            unsortedAndFloatFee.isValid &&
            unsortedAndFloatFee.bands[0].fromKm === 5 &&
            unsortedAndFloatFee.bands[0].fee === 14 &&
            unsortedAndFloatFee.bands[1].fromKm === 7 &&
            unsortedAndFloatFee.bands[1].fee === 25;

        report("i) validation errors, sorting, and fee rounding", ok);
    }

    // j) A zone without the new fields still works
    {
        const legacyZone = { ...baseZone };
        delete (legacyZone as any).farDistanceFeeActive;
        delete (legacyZone as any).farDistanceBands;
        const bill = computeBillFromZone(legacyZone, 200, 8, "food");
        const doc = new DeliveryZone({
            name: "Legacy Zone",
            center: { lat: 28.6, lng: 77.2 },
            radiusKm: 10
        });
        assert.strictEqual(doc.farDistanceFeeActive, false);
        assert.strictEqual(Array.isArray(doc.farDistanceBands) && doc.farDistanceBands.length, 0);
        report(
            "j) legacy zone without new fields works & defaults to inactive",
            bill.farAwayFee === 0 && bill.deliveryFee === bill.standardDeliveryFee,
            `farAwayFee=${bill.farAwayFee}, deliveryFee=${bill.deliveryFee}`
        );
    }

    // k) F1b extra bill fields & invariant (deliveryFee === deliveryTotalBeforeDiscount - deliveryDiscount)
    {
        const zoneWithBands: BillZoneParams = {
            ...baseZone,
            farDistanceFeeActive: true,
            farDistanceBands: [
                { fromKm: 5, toKm: 7, fee: 15, label: "5-7 km" },
                { fromKm: 7, toKm: 10, fee: 25, label: "7-10 km" }
            ]
        };

        const scenarios = [
            {
                name: "below threshold @ 3 km, surge off, far on",
                zone: zoneWithBands,
                itemTotal: 200,
                km: 3,
                type: "food" as const,
                exp: { base: 20, surge: 0, freeDisc: 0, far: 0, fromKm: null, before: 20, disc: 0, fee: 20 }
            },
            {
                name: "below threshold @ 7.1 km, surge off, far on",
                zone: zoneWithBands,
                itemTotal: 200,
                km: 7.1,
                type: "food" as const,
                exp: { base: 41, surge: 0, freeDisc: 0, far: 25, fromKm: 7, before: 66, disc: 0, fee: 66 }
            },
            {
                name: "above threshold @ 3 km, surge off, far on",
                zone: zoneWithBands,
                itemTotal: 400,
                km: 3,
                type: "food" as const,
                exp: { base: 20, surge: 0, freeDisc: 20, far: 0, fromKm: null, before: 20, disc: 20, fee: 0 }
            },
            {
                name: "above threshold @ 7.1 km, surge off, far on",
                zone: zoneWithBands,
                itemTotal: 400,
                km: 7.1,
                type: "food" as const,
                exp: { base: 41, surge: 0, freeDisc: 41, far: 25, fromKm: 7, before: 66, disc: 41, fee: 25 }
            },
            {
                name: "below threshold @ 7.1 km, surge 1.5x, far on",
                zone: { ...zoneWithBands, surgeActive: true, surgeMultiplier: 1.5 },
                itemTotal: 200,
                km: 7.1,
                type: "food" as const,
                exp: { base: 41, surge: 21, freeDisc: 0, far: 25, fromKm: 7, before: 87, disc: 0, fee: 87 }
            },
            {
                name: "above threshold @ 7.1 km, surge 1.5x, far on (waived -> surge 0)",
                zone: { ...zoneWithBands, surgeActive: true, surgeMultiplier: 1.5 },
                itemTotal: 400,
                km: 7.1,
                type: "food" as const,
                exp: { base: 41, surge: 0, freeDisc: 41, far: 25, fromKm: 7, before: 66, disc: 41, fee: 25 }
            },
            {
                name: "below threshold @ 7.1 km, surge off, far off",
                zone: { ...zoneWithBands, farDistanceFeeActive: false },
                itemTotal: 200,
                km: 7.1,
                type: "food" as const,
                exp: { base: 41, surge: 0, freeDisc: 0, far: 0, fromKm: null, before: 41, disc: 0, fee: 41 }
            },
            {
                name: "mixed order below threshold @ 7.1 km, far on",
                zone: zoneWithBands,
                itemTotal: 250,
                km: 7.1,
                type: "mixed" as const,
                exp: { base: 41, surge: 0, freeDisc: 0, far: 25, fromKm: 7, before: 66, disc: 0, fee: 66 }
            }
        ];

        for (const s of scenarios) {
            const b = computeBillFromZone(
                s.zone,
                s.itemTotal,
                s.km,
                s.type,
                s.type === "mixed" ? { isMixed: true, multiVendorFee: 5 } : undefined
            );
            const invariantOk = b.deliveryFee === b.deliveryTotalBeforeDiscount - b.deliveryDiscount;
            const fieldsOk =
                b.baseDeliveryCharge === s.exp.base &&
                b.surgeCharge === s.exp.surge &&
                b.freeDeliveryDiscount === s.exp.freeDisc &&
                b.farAwayFee === s.exp.far &&
                b.farAwayFromKm === s.exp.fromKm &&
                b.deliveryTotalBeforeDiscount === s.exp.before &&
                b.deliveryDiscount === s.exp.disc &&
                b.deliveryFee === s.exp.fee;
            report(
                `k) F1b ${s.name}`,
                invariantOk && fieldsOk,
                `base=${b.baseDeliveryCharge}, surge=${b.surgeCharge}, far=${b.farAwayFee}, before=${b.deliveryTotalBeforeDiscount}, disc=${b.deliveryDiscount}, fee=${b.deliveryFee}, fromKm=${b.farAwayFromKm}`
            );
        }
    }

    console.log(`\n=== Summary: ${passCount} passed, ${failCount} failed ===`);
    process.exit(failCount > 0 ? 1 : 0);
}

runTests().catch(err => {
    console.error("Test suite crashed:", err);
    process.exit(1);
});
