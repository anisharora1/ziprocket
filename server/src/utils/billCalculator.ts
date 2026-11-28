/**
 * billCalculator.ts
 *
 * Pure, shared billing logic extracted from deliveryZoneController.calculateBillDetails.
 * Both the checkout-preview endpoint and createOrder call this — so there is exactly
 * one source of truth for pricing, not two copies that can drift apart.
 *
 * No database calls. No side effects. Just math.
 */

export interface FarDistanceBand {
    fromKm: number;
    toKm?: number | null;
    fee: number;
    label?: string;
}

export interface BillZoneParams {
    baseDeliveryFee: number;
    baseDistanceKm: number;
    extraFeePerKm: number;
    minDeliveryFee: number;
    maxDeliveryFee: number;
    freeDeliveryThreshold: number;
    radiusKm?: number;

    smallOrderThreshold: number;
    smallOrderFee: number;
    smallOrderFeeActive: boolean;

    platformFee: number;
    platformFeeActive: boolean;
    gstPercentage: number;
    gstActive: boolean;
    packagingCharge: number;
    packagingChargeActive: boolean;
    convenienceFee: number;
    convenienceFeeActive: boolean;

    surgeMultiplier: number;
    surgeActive: boolean;

    multiVendorFee?: number;

    farDistanceFeeActive?: boolean;
    farDistanceBands?: FarDistanceBand[];
}

export interface BillDetails {
    itemTotal: number;
    deliveryFee: number;
    standardDeliveryFee: number;
    baseDeliveryCharge: number;
    freeDeliveryDiscount: number;
    farAwayFee: number;
    farAwayBandLabel: string;
    farAwayFromKm: number | null;
    deliveryTotalBeforeDiscount: number;
    deliveryDiscount: number;
    smallOrderFee: number;
    surgeCharge: number;
    platformFee: number;
    packagingCharge: number;
    convenienceFee: number;
    gst: number;
    multiVendorFee: number;
    grandTotal: number;
}

/**
 * Computes the far-away distance band surcharge.
 * Uses roundedDistance = Math.round(distanceKm * 10) / 10.
 * A band matches when roundedDistance > fromKm AND roundedDistance <= toKm
 * (missing/null toKm uses zone.radiusKm as the upper limit).
 * Never waived by freeDeliveryThreshold, never multiplied by surge, no GST.
 */
export function computeFarAwayFee(
    zone: Pick<BillZoneParams, "radiusKm" | "farDistanceFeeActive" | "farDistanceBands">,
    distanceKm: number
): { roundedDistance: number; farAwayFee: number; farAwayBandLabel: string; farAwayFromKm: number | null } {
    const roundedDistance = Math.round(distanceKm * 10) / 10;
    if (!zone.farDistanceFeeActive || !Array.isArray(zone.farDistanceBands) || zone.farDistanceBands.length === 0) {
        return { roundedDistance, farAwayFee: 0, farAwayBandLabel: "", farAwayFromKm: null };
    }

    for (const band of zone.farDistanceBands) {
        const effectiveToKm =
            band.toKm !== null && band.toKm !== undefined
                ? band.toKm
                : zone.radiusKm;
        const withinUpper =
            effectiveToKm !== undefined && effectiveToKm !== null
                ? roundedDistance <= effectiveToKm
                : true;

        if (roundedDistance > band.fromKm && withinUpper) {
            return {
                roundedDistance,
                farAwayFee: Math.round(band.fee),
                farAwayBandLabel: band.label ? String(band.label) : "",
                farAwayFromKm: band.fromKm
            };
        }
    }

    return { roundedDistance, farAwayFee: 0, farAwayBandLabel: "", farAwayFromKm: null };
}

/**
 * Compute a full bill breakdown from zone pricing parameters.
 *
 * @param zone        - Pricing parameters from the DeliveryZone document (or a subset matching BillZoneParams).
 * @param itemTotal   - The verified sum of (price × quantity) for all items in the cart.
 * @param distanceKm  - Road-distance in km from origin to destination.
 * @param _orderType  - "food" | "grocery" (reserved for future per-type logic).
 * @returns BillDetails with every line item and the grand total.
 */
export function computeBillFromZone(
    zone: BillZoneParams,
    itemTotal: number,
    distanceKm: number,
    orderType: "food" | "grocery" | "mixed" = "food",
    options?: { isMixed?: boolean; multiVendorFee?: number }
): BillDetails {
    // ── Delivery Fee ───────────────────────────────────────────────────
    let rawDeliveryFee = zone.baseDeliveryFee;
    if (distanceKm > zone.baseDistanceKm) {
        const extraDistance = distanceKm - zone.baseDistanceKm;
        rawDeliveryFee += extraDistance * zone.extraFeePerKm;
    }

    // Clamp within min & max caps (baseDeliveryCharge is before free-delivery waiver and surge)
    const baseDeliveryCharge = Math.ceil(
        Math.min(zone.maxDeliveryFee, Math.max(zone.minDeliveryFee, rawDeliveryFee))
    );

    // Free delivery threshold (waives standard delivery fee only, NOT farAwayFee)
    const isFreeDeliveryWaived = itemTotal >= zone.freeDeliveryThreshold;
    const freeDeliveryDiscount = isFreeDeliveryWaived ? baseDeliveryCharge : 0;
    let standardDeliveryFee = isFreeDeliveryWaived ? 0 : baseDeliveryCharge;

    // ── Small Order Handling Fee ────────────────────────────────────────
    let smallOrderFee = 0;
    if (itemTotal > 0 && itemTotal < zone.smallOrderThreshold && zone.smallOrderFeeActive) {
        smallOrderFee = zone.smallOrderFee;
    }

    // ── Surge Pricing (applies to standardDeliveryFee only, NOT farAwayFee) ─
    let surgeCharge = 0;
    if (zone.surgeActive && zone.surgeMultiplier > 1.0) {
        surgeCharge = Math.ceil(standardDeliveryFee * (zone.surgeMultiplier - 1.0));
        standardDeliveryFee = Math.ceil(standardDeliveryFee * zone.surgeMultiplier);
    }

    // ── Far-Distance Delivery Band Charge ──────────────────────────────
    const { farAwayFee, farAwayBandLabel, farAwayFromKm } = computeFarAwayFee(zone, distanceKm);

    // deliveryFee is the TOTAL delivery-related charge (standardDeliveryFee + farAwayFee),
    // so every existing caller, the saved Order.deliveryCharge, and cancellation refund keep working.
    const deliveryFee = standardDeliveryFee + farAwayFee;
    const deliveryTotalBeforeDiscount = baseDeliveryCharge + surgeCharge + farAwayFee;
    const deliveryDiscount = freeDeliveryDiscount;

    // ── Flat Fees ──────────────────────────────────────────────────────
    const platformFee = zone.platformFeeActive ? zone.platformFee : 0;
    const packagingCharge = zone.packagingChargeActive ? zone.packagingCharge : 0;
    const convenienceFee = zone.convenienceFeeActive ? zone.convenienceFee : 0;

    // ── Multi-Vendor Fee (mixed orders only) ───────────────────────────
    const isMixed = orderType === "mixed" || !!options?.isMixed;
    const multiVendorFee = isMixed
        ? (options?.multiVendorFee !== undefined
            ? options.multiVendorFee
            : (zone.multiVendorFee !== undefined ? zone.multiVendorFee : 5))
        : 0;

    // ── GST ────────────────────────────────────────────────────────────
    let gst = 0;
    if (zone.gstActive) {
        gst = Math.round(itemTotal * (zone.gstPercentage / 100));
    }

    // ── Grand Total ────────────────────────────────────────────────────
    const grandTotal = Math.max(
        0,
        itemTotal + deliveryFee + smallOrderFee + platformFee + packagingCharge + convenienceFee + gst + multiVendorFee
    );

    return {
        itemTotal,
        deliveryFee,
        standardDeliveryFee,
        baseDeliveryCharge,
        freeDeliveryDiscount,
        farAwayFee,
        farAwayBandLabel,
        farAwayFromKm,
        deliveryTotalBeforeDiscount,
        deliveryDiscount,
        smallOrderFee,
        surgeCharge,
        platformFee,
        packagingCharge,
        convenienceFee,
        gst,
        multiVendorFee,
        grandTotal,
    };
}
