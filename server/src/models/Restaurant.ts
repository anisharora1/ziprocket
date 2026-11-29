import mongoose, { Schema, Types } from "mongoose";
import { BaseDocument } from "../types/common";
import { normalizeDoc, normalizeUpdatePayload } from "../utils/normalization";
import { DEFAULT_COMMISSION_PERCENT } from "../constants";

export interface IRestaurantImage {
    url: string;
    publicId: string;
}

export interface ICommissionHistoryEntry {
    from: number;
    to: number;
    changedBy?: Types.ObjectId;
    changedAt: Date;
    note?: string;
}

export interface IRestaurant extends BaseDocument {
    name: string;
    owner: Types.ObjectId;
    phone: string;

    location: {
        address: string;
        lat: number;
        lng: number;
    };
    locationNeedsReview?: boolean;

    isActive: boolean;
    isBlocked: boolean;

    status: "pending" | "approved" | "rejected";

    commission: number;
    commissionHistory?: ICommissionHistoryEntry[];
    rating: number;
    totalOrders: number;
    cancellationCount: number;

    // Additional Registration Fields
    ownerName: string;
    cuisines: string;
    fssaiNumber: string;
    panNumber: string;
    gstNumber?: string;
    bankDetails: {
        accountNumber: string;
        ifscCode: string;
    };
    deliveryZone?: Types.ObjectId;
    image?: IRestaurantImage;
    logo?: IRestaurantImage;
    gallery?: IRestaurantImage[];
    availabilityStatus: "open" | "closed" | "disabled";
    operatingHours?: {
        open: string;
        close: string;
    };
}

const restaurantSchema = new Schema<IRestaurant>({
    name: { type: String, required: true },

    owner: { type: Schema.Types.ObjectId, ref: "User" },

    phone: String,

    location: {
        address: String,
        lat: Number,
        lng: Number
    },
    locationNeedsReview: { type: Boolean, default: false },

    isActive: { type: Boolean, default: true },

    isBlocked: { type: Boolean, default: false },

    status: {
        type: String,
        enum: ["pending", "approved", "rejected"],
        default: "pending"
    },

    commission: { type: Number, default: DEFAULT_COMMISSION_PERCENT, min: 0, max: 100 },

    commissionHistory: {
        type: [{
            from: { type: Number, required: true },
            to: { type: Number, required: true },
            changedBy: { type: Schema.Types.ObjectId, ref: "User" },
            changedAt: { type: Date, default: Date.now },
            note: { type: String, trim: true, maxlength: 500 }
        }],
        default: [],
        select: false
    },

    rating: { type: Number, default: 0 },

    totalOrders: { type: Number, default: 0 },

    cancellationCount: { type: Number, default: 0 },

    ownerName: { type: String, required: true },
    cuisines: { type: String, required: true },
    fssaiNumber: { type: String, required: true },
    panNumber: { type: String, required: true },
    gstNumber: { type: String },
    bankDetails: {
        accountNumber: { type: String, required: true },
        ifscCode: { type: String, required: true }
    },
    deliveryZone: { type: Schema.Types.ObjectId, ref: "DeliveryZone" },

    image: {
        url: String,
        publicId: String
    },
    logo: {
        url: String,
        publicId: String
    },
    gallery: {
        type: [{
            url: { type: String, required: true },
            publicId: { type: String, required: true }
        }],
        default: []
    },
    availabilityStatus: {
        type: String,
        enum: ["open", "closed", "disabled"],
        default: "open"
    },
    operatingHours: {
        open: { type: String, default: "09:00" },
        close: { type: String, default: "22:00" }
    }

}, { 
    timestamps: true,
    toJSON: {
        transform: (doc, ret: any) => {
            if (ret.image) ret.image = ret.image.url || ret.image;
            if (ret.logo) ret.logo = ret.logo.url || ret.logo;
            if (ret.gallery && Array.isArray(ret.gallery)) {
                ret.gallery = ret.gallery.map((img: any) => img.url || img);
            }
            return ret;
        }
    },
    toObject: {
        transform: (doc, ret: any) => {
            if (ret.image) ret.image = ret.image.url || ret.image;
            if (ret.logo) ret.logo = ret.logo.url || ret.logo;
            if (ret.gallery && Array.isArray(ret.gallery)) {
                ret.gallery = ret.gallery.map((img: any) => img.url || img);
            }
            return ret;
        }
    }
});

// Indexes for owner lookup, delivery zone availability, and admin compliance monitoring
restaurantSchema.index({ owner: 1 }, { unique: true });
restaurantSchema.index({ deliveryZone: 1, status: 1, isActive: 1 });
restaurantSchema.index({ cancellationCount: -1 });

// Text index for restaurant search
restaurantSchema.index(
    { name: "text", ownerName: "text", cuisines: "text", "location.address": "text" },
    { weights: { name: 10, cuisines: 5, "location.address": 2, ownerName: 1 }, name: "RestaurantTextSearch" }
);

const restaurantSchemaFields = {
    name: "title" as const,
    cuisines: "title" as const
};

restaurantSchema.pre("save", function(this: any) {
    normalizeDoc(this, restaurantSchemaFields);
});

const restaurantUpdateHooks = ["findOneAndUpdate", "updateOne", "updateMany"];
restaurantUpdateHooks.forEach(hook => {
    restaurantSchema.pre(hook as any, function(this: any) {
        const update = this.getUpdate();
        normalizeUpdatePayload(update, restaurantSchemaFields);
    });
});

export default mongoose.model<IRestaurant>("Restaurant", restaurantSchema);