/**
 * Backfills `commissionRate` on existing FOOD orders that do not have one yet.
 *
 * Freezes today's settlement behaviour before per-restaurant commission editing goes live:
 *   - Uses `restaurant.commission` if it is a finite number
 *   - Otherwise uses 10 (the legacy settlement fallback)
 *
 * Usage (from server/):
 *   Dry run (default, writes nothing):
 *     npx ts-node src/scripts/backfillCommissionRate.ts
 *     npx ts-node src/scripts/backfillCommissionRate.ts --dry-run
 *
 *   Apply writes:
 *     npx ts-node src/scripts/backfillCommissionRate.ts --apply
 */
import "dotenv/config";
import mongoose from "mongoose";
import dbConnect from "../config/dbConnect";
import Order from "../models/Order";
import Restaurant from "../models/Restaurant";
import Payout from "../models/Payout";
import { getSettlementPeriod } from "../controllers/payoutController";

const LEGACY_FALLBACK_COMMISSION = 10;
const BATCH_SIZE = 500;

export interface BackfillSummary {
    mode: "dry-run" | "apply";
    ordersMatched: number;
    ordersUpdated: number;
    remainingWithoutCommissionRate: number;
    perRestaurantRates: Array<{
        restaurantId: string;
        restaurantName: string;
        rate: number;
        orderCount: number;
        hasCommissionField: boolean;
    }>;
    missingCommissionRestaurants: Array<{
        restaurantId: string;
        restaurantName: string;
        fallbackRate: number;
        unpaidOrderCount: number;
        unpaidItemValue: number;
    }>;
}

export async function runBackfillCommissionRate(options?: { apply?: boolean }): Promise<BackfillSummary> {
    const apply = options?.apply === true;
    const mode: "dry-run" | "apply" = apply ? "apply" : "dry-run";

    const missingRateFilter = {
        orderType: "food",
        restaurant: { $exists: true, $ne: null },
        $or: [
            { commissionRate: { $exists: false } },
            { commissionRate: null }
        ]
    };

    const [restaurants, paidPayouts, ordersToBackfill] = await Promise.all([
        Restaurant.find({}).select("_id name commission").lean(),
        Payout.find({ recipientType: "restaurant", status: "paid" })
            .select("restaurant periodIdentifier")
            .lean(),
        Order.find(missingRateFilter)
            .select("_id restaurant items deliveredAt createdAt")
            .lean()
    ]);

    const restaurantMap = new Map<string, { name: string; hasCommission: boolean; rate: number }>();
    for (const r of restaurants as any[]) {
        const hasCommission = typeof r.commission === "number" && Number.isFinite(r.commission);
        restaurantMap.set(r._id.toString(), {
            name: r.name || "Unknown Restaurant",
            hasCommission,
            rate: hasCommission ? r.commission : LEGACY_FALLBACK_COMMISSION
        });
    }

    const paidPeriodsSet = new Set<string>();
    for (const p of paidPayouts as any[]) {
        if (p.restaurant && p.periodIdentifier) {
            paidPeriodsSet.add(`${p.restaurant.toString()}:${p.periodIdentifier}`);
        }
    }

    const perRestaurantTracker = new Map<
        string,
        {
            restaurantId: string;
            restaurantName: string;
            rate: number;
            orderCount: number;
            hasCommissionField: boolean;
            unpaidOrderCount: number;
            unpaidItemValue: number;
        }
    >();

    const bulkOps: any[] = [];

    for (const order of ordersToBackfill as any[]) {
        const restId = order.restaurant.toString();
        const restInfo = restaurantMap.get(restId) || {
            name: "Unknown Restaurant",
            hasCommission: false,
            rate: LEGACY_FALLBACK_COMMISSION
        };

        let tracker = perRestaurantTracker.get(restId);
        if (!tracker) {
            tracker = {
                restaurantId: restId,
                restaurantName: restInfo.name,
                rate: restInfo.rate,
                orderCount: 0,
                hasCommissionField: restInfo.hasCommission,
                unpaidOrderCount: 0,
                unpaidItemValue: 0
            };
            perRestaurantTracker.set(restId, tracker);
        }
        tracker.orderCount += 1;

        if (!restInfo.hasCommission) {
            const refDate = order.deliveredAt || order.createdAt || new Date();
            const { identifier } = getSettlementPeriod(new Date(refDate));
            if (!paidPeriodsSet.has(`${restId}:${identifier}`)) {
                const itemValue = (order.items || []).reduce(
                    (sum: number, item: any) => sum + (item.price || 0) * (item.quantity || 1),
                    0
                );
                tracker.unpaidOrderCount += 1;
                tracker.unpaidItemValue += itemValue;
            }
        }

        bulkOps.push({
            updateOne: {
                filter: {
                    _id: order._id,
                    $or: [
                        { commissionRate: { $exists: false } },
                        { commissionRate: null }
                    ]
                },
                update: { $set: { commissionRate: restInfo.rate } }
            }
        });
    }

    const perRestaurantRates = Array.from(perRestaurantTracker.values()).map(t => ({
        restaurantId: t.restaurantId,
        restaurantName: t.restaurantName,
        rate: t.rate,
        orderCount: t.orderCount,
        hasCommissionField: t.hasCommissionField
    }));

    const missingCommissionRestaurants = Array.from(perRestaurantTracker.values())
        .filter(t => !t.hasCommissionField)
        .map(t => ({
            restaurantId: t.restaurantId,
            restaurantName: t.restaurantName,
            fallbackRate: LEGACY_FALLBACK_COMMISSION,
            unpaidOrderCount: t.unpaidOrderCount,
            unpaidItemValue: t.unpaidItemValue
        }));

    console.log(`\n=== Backfill Order commissionRate (${mode.toUpperCase()}) ===`);
    console.log(`Food orders matching backfill criteria: ${ordersToBackfill.length}`);

    if (perRestaurantRates.length > 0) {
        console.log("\nPer-restaurant rate summary:");
        for (const entry of perRestaurantRates) {
            console.log(
                `  - ${entry.restaurantName} (${entry.restaurantId}): ${entry.rate}% across ${entry.orderCount} order(s)`
            );
        }
    }

    console.log("\n[MISSING COMMISSION FIELD — USING 10% LEGACY FALLBACK]:");
    if (missingCommissionRestaurants.length === 0) {
        console.log("  None.");
    } else {
        for (const m of missingCommissionRestaurants) {
            console.log(
                `  - ${m.restaurantName} (${m.restaurantId}): fallback=${m.fallbackRate}%, unpaidOrders=${m.unpaidOrderCount}, unpaidItemValue=₹${m.unpaidItemValue}`
            );
        }
    }

    let ordersUpdated = 0;
    if (apply && bulkOps.length > 0) {
        for (let i = 0; i < bulkOps.length; i += BATCH_SIZE) {
            const batch = bulkOps.slice(i, i + BATCH_SIZE);
            const res = await Order.bulkWrite(batch, { ordered: false });
            ordersUpdated += res.modifiedCount || 0;
        }
        console.log(`\n[APPLY] Updated ${ordersUpdated} food order(s) in batches of ${BATCH_SIZE}.`);
    } else if (!apply) {
        console.log(`\n[DRY-RUN] No database writes performed. Re-run with --apply to update ${ordersToBackfill.length} order(s).`);
    }

    const remainingWithoutCommissionRate = apply
        ? await Order.countDocuments(missingRateFilter)
        : ordersToBackfill.length;

    if (apply) {
        console.log(`[VERIFICATION] Food orders still without commissionRate: ${remainingWithoutCommissionRate}`);
    }

    return {
        mode,
        ordersMatched: ordersToBackfill.length,
        ordersUpdated,
        remainingWithoutCommissionRate,
        perRestaurantRates,
        missingCommissionRestaurants
    };
}

async function main() {
    const args = process.argv.slice(2);
    const apply = args.includes("--apply");

    try {
        await dbConnect();
        await runBackfillCommissionRate({ apply });
    } catch (error: any) {
        console.error("[Backfill Error]", error?.message || error);
        process.exitCode = 1;
    } finally {
        await mongoose.disconnect();
    }
}

if (require.main === module) {
    main();
}
