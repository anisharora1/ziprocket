import { z } from "zod";

export const createOrderSchema = z.object({
    orderType: z.enum(["food", "grocery"]).default("food"),
    restaurant: z.string().optional(),
    user: z.string().optional(),
    items: z.array(z.object({
        menuItem: z.string().optional(),
        groceryItem: z.string().optional(),
        quantity: z.number().int().positive("Quantity must be a positive integer"),
        price: z.number().nonnegative().optional()
    })).min(1, "Order must contain at least one item"),
    totalAmount: z.number().nonnegative("Total amount cannot be negative"),
    deliveryCharge: z.number().nonnegative().default(0),
    paymentMethod: z.enum(["COD", "ONLINE"]),
    distance: z.number().nonnegative().optional(),
    address: z.object({
        fullAddress: z.string().min(3, "Full address is required"),
        lat: z.number({ message: "Latitude coordinate is required" }),
        lng: z.number({ message: "Longitude coordinate is required" }),
        deliveryAddress: z.union([
            z.string(),
            z.object({
                houseNumber: z.string().optional().nullable(),
                street: z.string().optional().nullable(),
                locality: z.string().optional().nullable(),
                village: z.string().optional().nullable(),
                landmark: z.string().optional().nullable(),
                pincode: z.string().optional().nullable(),
                instructions: z.string().optional().nullable()
            }),
            z.record(z.string(), z.any())
        ]).optional().nullable(),
        pincode: z.string().optional().nullable()
    }),
    whatsappOrder: z.boolean().optional().default(false),
    couponCode: z.string().optional().nullable(),
    phone: z.string().optional().nullable()
}).passthrough();

export const validateCouponSchema = z.object({
    code: z.string().min(1, "Coupon code is required"),
    subtotal: z.number().nonnegative("Subtotal cannot be negative"),
    userId: z.string().optional(),
    zoneId: z.string().optional(),
    restaurantId: z.string().optional(),
    orderType: z.enum(["food", "grocery"]).optional()
});

export const userLoginSchema = z.object({
    phone: z.string().min(10, "Valid phone number is required"),
    password: z.string().min(6, "Password must be at least 6 characters")
});

export const userRegisterSchema = z.object({
    name: z.string().min(2, "Name must be at least 2 characters"),
    phone: z.string().min(10, "Valid phone number is required"),
    password: z.string().min(6, "Password must be at least 6 characters"),
    email: z.string().email().optional().or(z.literal("")),
    role: z.enum(["customer", "seller", "delivery_boy", "grocery_moderator"]).optional().default("customer")
});


/**
 * Validates and normalizes discountedPrice relative to price.
 * - An empty or 0 discountedPrice means no discount and must be stored as undefined.
 * - Otherwise, discountedPrice must be a positive number lower than price.
 */
export function validateDiscountedPrice(
    discountedPrice: any,
    price: number
): { isValid: true; value: number | undefined } | { isValid: false; message: string } {
    if (
        discountedPrice === undefined ||
        discountedPrice === null ||
        discountedPrice === "" ||
        (typeof discountedPrice === "string" && discountedPrice.trim() === "")
    ) {
        return { isValid: true, value: undefined };
    }

    const num = Number(discountedPrice);
    if (isNaN(num)) {
        return { isValid: false, message: "Discounted price must be lower than the price" };
    }

    if (num === 0) {
        return { isValid: true, value: undefined };
    }

    if (num < 0 || num >= Number(price)) {
        return { isValid: false, message: "Discounted price must be lower than the price" };
    }

    return { isValid: true, value: num };
}

/**
 * Validates and normalizes restaurant commission percentage.
 * - Must be a finite number between 0 and 100 (inclusive).
 * - Rejects non-numeric strings, booleans, null, arrays, objects, NaN, Infinity.
 * - Rounds to the nearest 0.5 step.
 * - 0 is valid and preserved as 0.
 */
export function validateCommission(
    commission: unknown
): { isValid: true; value: number } | { isValid: false; message: string } {
    if (typeof commission !== "number" && typeof commission !== "string") {
        return { isValid: false, message: "Commission must be a finite number between 0 and 100." };
    }

    if (typeof commission === "string" && commission.trim() === "") {
        return { isValid: false, message: "Commission must be a finite number between 0 and 100." };
    }

    const num = typeof commission === "number" ? commission : Number(commission);
    if (!Number.isFinite(num) || num < 0 || num > 100) {
        return { isValid: false, message: "Commission must be a finite number between 0 and 100." };
    }

    const rounded = Math.round(num * 2) / 2;
    return { isValid: true, value: rounded === 0 ? 0 : rounded };
}

export const createMenuItemSchema = z.object({
    name: z.string().min(1, "Name is required"),
    price: z.number().nonnegative("Price must be a valid non-negative number"),
    discountedPrice: z.any().optional()
}).refine(data => {
    return validateDiscountedPrice(data.discountedPrice, data.price).isValid;
}, {
    message: "Discounted price must be lower than the price",
    path: ["discountedPrice"]
});

export const updateMenuItemSchema = z.object({
    name: z.string().optional(),
    price: z.number().nonnegative("Price must be a valid non-negative number").optional(),
    discountedPrice: z.any().optional()
}).refine(data => {
    if (data.price !== undefined && data.discountedPrice !== undefined) {
        return validateDiscountedPrice(data.discountedPrice, data.price).isValid;
    }
    return true;
}, {
    message: "Discounted price must be lower than the price",
    path: ["discountedPrice"]
});

export const createGroceryProductSchema = z.object({
    name: z.string().min(1, "Name is required"),
    price: z.number().nonnegative("Price cannot be negative"),
    discountedPrice: z.any().optional()
}).refine(data => {
    return validateDiscountedPrice(data.discountedPrice, data.price).isValid;
}, {
    message: "Discounted price must be lower than the price",
    path: ["discountedPrice"]
});

export const updateGroceryProductSchema = z.object({
    name: z.string().optional(),
    price: z.number().nonnegative("Price cannot be negative").optional(),
    discountedPrice: z.any().optional()
}).refine(data => {
    if (data.price !== undefined && data.discountedPrice !== undefined) {
        return validateDiscountedPrice(data.discountedPrice, data.price).isValid;
    }
    return true;
}, {
    message: "Discounted price must be lower than the price",
    path: ["discountedPrice"]
});

export interface NormalizedFarDistanceBand {
    fromKm: number;
    toKm: number | null;
    fee: number;
    label: string;
}

/**
 * Validates, rounds fees, and sorts far-distance bands ascending by fromKm.
 * Used by both zone create/update controllers and unit tests.
 */
export function validateAndNormalizeFarDistanceConfig(params: {
    farDistanceFeeActive?: boolean;
    farDistanceBands?: any[];
    radiusKm: number;
}): { isValid: true; bands: NormalizedFarDistanceBand[] } | { isValid: false; message: string } {
    const active = Boolean(params.farDistanceFeeActive);
    const rawBands = params.farDistanceBands ?? [];
    const radiusKm = Number(params.radiusKm);

    if (!Number.isFinite(radiusKm) || radiusKm <= 0) {
        return { isValid: false, message: "Zone radiusKm must be a positive number." };
    }

    if (!Array.isArray(rawBands)) {
        return { isValid: false, message: "farDistanceBands must be an array." };
    }

    if (rawBands.length > 6) {
        return { isValid: false, message: `At most 6 far-distance bands are allowed (received ${rawBands.length}).` };
    }

    if (active && rawBands.length === 0) {
        return { isValid: false, message: "At least one far-distance band is required when farDistanceFeeActive is enabled." };
    }

    if (rawBands.length === 0) {
        return { isValid: true, bands: [] };
    }

    const normalized: NormalizedFarDistanceBand[] = [];

    for (let i = 0; i < rawBands.length; i++) {
        const band = rawBands[i] || {};
        const bandNum = i + 1;

        const fromKm = Number(band.fromKm);
        if (band.fromKm === undefined || band.fromKm === null || band.fromKm === "" || !Number.isFinite(fromKm) || fromKm < 0) {
            return { isValid: false, message: `Band ${bandNum}: fromKm must be a number >= 0.` };
        }

        if (fromKm >= radiusKm) {
            return {
                isValid: false,
                message: `Band ${bandNum}: fromKm (${fromKm} km) must be less than zone radiusKm (${radiusKm} km).`
            };
        }

        const hasToKm = band.toKm !== undefined && band.toKm !== null && band.toKm !== "";
        let toKm: number | null = null;
        if (hasToKm) {
            toKm = Number(band.toKm);
            if (!Number.isFinite(toKm) || toKm <= fromKm) {
                return {
                    isValid: false,
                    message: `Band ${bandNum}: toKm (${band.toKm}) must be greater than fromKm (${fromKm}).`
                };
            }
            if (toKm > radiusKm) {
                return {
                    isValid: false,
                    message: `Band ${bandNum}: toKm (${toKm} km) cannot exceed zone radiusKm (${radiusKm} km).`
                };
            }
        }

        const rawFee = Number(band.fee);
        if (band.fee === undefined || band.fee === null || band.fee === "" || !Number.isFinite(rawFee) || rawFee < 0) {
            return { isValid: false, message: `Band ${bandNum}: fee must be a number >= 0.` };
        }
        const fee = Math.round(rawFee);

        const label = band.label !== undefined && band.label !== null ? String(band.label).trim() : "";
        if (label.length > 40) {
            return { isValid: false, message: `Band ${bandNum}: label cannot exceed 40 characters.` };
        }

        normalized.push({ fromKm, toKm, fee, label });
    }

    // Sort ascending by fromKm server-side before overlap/open-end checks and saving
    normalized.sort((a, b) => a.fromKm - b.fromKm);

    for (let i = 0; i < normalized.length; i++) {
        const bandNum = i + 1;
        const curr = normalized[i];

        if (curr.toKm === null && i < normalized.length - 1) {
            return {
                isValid: false,
                message: `Band ${bandNum}: missing toKm is only allowed on the last band.`
            };
        }

        if (i > 0) {
            const prev = normalized[i - 1];
            if (prev.toKm !== null && curr.fromKm < prev.toKm) {
                return {
                    isValid: false,
                    message: `Band ${bandNum}: fromKm (${curr.fromKm} km) overlaps with Band ${i} (toKm ${prev.toKm} km); next fromKm must be >= previous toKm.`
                };
            }
        }
    }

    return { isValid: true, bands: normalized };
}

export const farDistanceBandSchema = z.object({
    fromKm: z.number().min(0, "fromKm must be >= 0"),
    toKm: z.number().nullable().optional(),
    fee: z.number().min(0, "fee must be >= 0"),
    label: z.string().max(40, "label cannot exceed 40 characters").optional()
});

export const createDeliveryZoneSchema = z.object({
    name: z.string().min(1, "Zone name is required"),
    isActive: z.boolean().optional(),
    pincodes: z.array(z.string()).optional(),
    center: z.object({
        lat: z.number(),
        lng: z.number()
    }),
    radiusKm: z.number().positive("Radius must be positive"),
    farDistanceFeeActive: z.boolean().optional().default(false),
    farDistanceBands: z.array(farDistanceBandSchema).max(6, "At most 6 far-distance bands are allowed").optional().default([])
}).passthrough();

export const updateDeliveryZoneSchema = z.object({
    name: z.string().min(1, "Zone name cannot be empty").optional(),
    isActive: z.boolean().optional(),
    pincodes: z.array(z.string()).optional(),
    center: z.object({
        lat: z.number(),
        lng: z.number()
    }).optional(),
    radiusKm: z.number().positive("Radius must be positive").optional(),
    farDistanceFeeActive: z.boolean().optional(),
    farDistanceBands: z.array(farDistanceBandSchema).max(6, "At most 6 far-distance bands are allowed").optional()
}).passthrough();
