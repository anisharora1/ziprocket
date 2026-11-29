import { Request, Response } from "express";
import mongoose from "mongoose";
import Restaurant from "../models/Restaurant";
import MenuItem from "../models/MenuItem";
import { uploadToCloudinary, deleteFromCloudinary } from "../services/cloudinaryService";
import * as restaurantCacheService from "../services/restaurantCacheService";
import { emitToRooms } from "../services/socketService";
import { isWithinOperatingHours, isRestaurantAcceptingOrders } from "../utils/restaurantHours";
import { validateDiscountedPrice, validateCommission } from "../validators/schemas";
import { DEFAULT_COMMISSION_PERCENT } from "../constants";

// Helper to safely delete from Cloudinary without crashing the request pipeline
async function safeDeleteCloudinary(publicId?: string): Promise<void> {
    if (!publicId) return;
    try {
        await deleteFromCloudinary(publicId);
    } catch (err) {
        console.warn(`Failed to delete Cloudinary asset with publicId: ${publicId}`, err);
    }
}

// --- RESTAURANT OPERATIONS ---

// Create a new restaurant
export const createRestaurant = async (req: Request, res: Response): Promise<void> => {
    try {
        const { name, owner, phone, location, cuisines, ownerName, fssaiNumber, panNumber, bankDetails, deliveryZone, operatingHours } = req.body;

        const newRestaurant = new Restaurant({
            name,
            owner,
            phone,
            location,
            cuisines,
            ownerName,
            fssaiNumber,
            panNumber,
            bankDetails,
            deliveryZone,
            operatingHours: operatingHours || { open: "09:00", close: "22:00" }
        });

        await newRestaurant.save();

        // Invalidate list caches
        await restaurantCacheService.invalidateRestaurantCache();

        res.status(201).json({
            success: true,
            message: "Restaurant created successfully",
            restaurant: newRestaurant
        });
    } catch (error: any) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// Get all restaurants (can filter by status, isActive, deliveryZone)
export const getAllRestaurants = async (req: Request, res: Response): Promise<void> => {
    try {
        const { status, isActive, deliveryZone } = req.query;

        // Pagination with sensible defaults
        const page = parseInt(req.query.page as string) || 1;
        const limit = Math.min(parseInt(req.query.limit as string) || 20, 50); // Cap at 50
        const skip = (page - 1) * limit;

        const sortByRating = req.query.sort === "rating";
        let cacheKeySuffix = `list:${status || "any"}:${isActive !== undefined ? isActive : "any"}:${deliveryZone || "any"}:p${page}:l${limit}`;
        if (sortByRating) {
            cacheKeySuffix += ":byRating";
        }

        const cachedList = await restaurantCacheService.getCachedRestaurantList(cacheKeySuffix);
        if (cachedList) {
            res.status(200).json({
                success: true,
                count: cachedList.length,
                restaurants: cachedList
            });
            return;
        }

        let filter: any = {};
        
        if (status) filter.status = status;
        if (isActive !== undefined) filter.isActive = isActive === 'true';
        if (deliveryZone) {
            if (mongoose.Types.ObjectId.isValid(deliveryZone as string)) {
                filter.deliveryZone = new mongoose.Types.ObjectId(deliveryZone as string);
            } else {
                filter.deliveryZone = deliveryZone;
            }
        }

        const restaurants = await Restaurant.aggregate([
            { $match: filter },
            ...(sortByRating ? [{ $sort: { rating: -1, totalOrders: -1 } as const }] : []),
            { $skip: skip },
            { $limit: limit },
            {
                $lookup: {
                    from: "menuitems",
                    let: { restId: "$_id" },
                    pipeline: [
                        { $match: { $expr: { $and: [{ $eq: ["$restaurant", "$$restId"] }, { $eq: ["$isAvailable", true] }] } } },
                        { $sort: { isFeatured: -1, price: -1 } },
                        { $limit: 10 },
                        { $project: { name: 1, price: 1, discountedPrice: 1, isFeatured: 1, prepTimeMinutes: 1, spiceLevel: 1, images: 1 } }
                    ],
                    as: "popularItems"
                }
            },
            {
                $project: {
                    name: 1,
                    phone: 1,
                    cuisines: 1,
                    image: 1,
                    logo: 1,
                    rating: 1,
                    isActive: 1,
                    totalOrders: 1,
                    status: 1,
                    availabilityStatus: 1,
                    operatingHours: 1,
                    location: 1,
                    deliveryZone: 1,
                    popularItems: 1
                }
            }
        ]);

        const normalizedRestaurants = restaurants.map((r: any) => {
            const operatingHours = r.operatingHours || { open: "09:00", close: "22:00" };
            const isCurrentlyOpen = isRestaurantAcceptingOrders(r);
            return {
                ...r,
                operatingHours,
                isCurrentlyOpen,
                popularItems: Array.isArray(r.popularItems)
                    ? r.popularItems.map((item: any) => ({
                        ...item,
                        images: Array.isArray(item.images) ? item.images.map((img: any) => img.url || img) : []
                    }))
                    : []
            };
        });

        // Cache lists in Redis
        await restaurantCacheService.cacheRestaurantList(cacheKeySuffix, normalizedRestaurants);

        res.status(200).json({
            success: true,
            count: normalizedRestaurants.length,
            restaurants: normalizedRestaurants
        });
    } catch (error: any) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// Get the authenticated seller's restaurant
export const getMyRestaurant = async (req: Request, res: Response): Promise<void> => {
    try {
        const restaurant = await Restaurant.findOne({ owner: req.user?._id }).populate("owner", "name email");

        if (!restaurant) {
            res.status(404).json({ success: false, message: "No restaurant found for this seller" });
            return;
        }

        const restObj = restaurant.toObject();
        const operatingHours = restObj.operatingHours || { open: "09:00", close: "22:00" };
        const isCurrentlyOpen = isRestaurantAcceptingOrders(restObj);

        res.status(200).json({
            success: true,
            restaurant: {
                ...restObj,
                operatingHours,
                isCurrentlyOpen
            }
        });
    } catch (error: any) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// Get a single restaurant by ID
export const getRestaurantById = async (req: Request, res: Response): Promise<void> => {
    try {
        const id = req.params.id as string;
        const cachedDetail = await restaurantCacheService.getCachedRestaurantDetail(id);
        if (cachedDetail) {
            res.status(200).json({
                success: true,
                restaurant: cachedDetail
            });
            return;
        }

        const restaurant = await Restaurant.findById(id).populate("owner", "name email").lean();

        if (!restaurant) {
            res.status(404).json({ success: false, message: "Restaurant not found" });
            return;
        }

        const operatingHours = (restaurant as any).operatingHours || { open: "09:00", close: "22:00" };
        const isCurrentlyOpen = isRestaurantAcceptingOrders(restaurant);

        const restaurantWithOpenState = {
            ...restaurant,
            operatingHours,
            isCurrentlyOpen
        };

        // Cache detail in Redis
        await restaurantCacheService.cacheRestaurantDetail(id, restaurantWithOpenState);

        res.status(200).json({
            success: true,
            restaurant: restaurantWithOpenState
        });
    } catch (error: any) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// Update restaurant details
export const updateRestaurant = async (req: Request, res: Response): Promise<void> => {
    try {
        const restaurantToUpdate = await Restaurant.findById(req.params.id);
        if (!restaurantToUpdate) {
            res.status(404).json({ success: false, message: "Restaurant not found" });
            return;
        }

        const { name, phone, location, isActive, availabilityStatus, cuisines, locationNeedsReview, operatingHours } = req.body;

        const updateFields: any = {};
        if (name !== undefined) updateFields.name = name;
        if (phone !== undefined) updateFields.phone = phone;
        if (locationNeedsReview !== undefined) updateFields.locationNeedsReview = locationNeedsReview;
        if (location !== undefined) {
            if (typeof location === "string") {
                try {
                    updateFields.location = JSON.parse(location);
                } catch {
                    updateFields.location = {
                        address: location,
                        lat: restaurantToUpdate.location?.lat || 0,
                        lng: restaurantToUpdate.location?.lng || 0
                    };
                }
            } else {
                updateFields.location = {
                    address: location.address !== undefined ? location.address : (restaurantToUpdate.location?.address || ""),
                    lat: location.lat !== undefined ? Number(location.lat) : (restaurantToUpdate.location?.lat || 0),
                    lng: location.lng !== undefined ? Number(location.lng) : (restaurantToUpdate.location?.lng || 0)
                };
            }
        }
        if (isActive !== undefined) updateFields.isActive = isActive;
        if (availabilityStatus !== undefined) updateFields.availabilityStatus = availabilityStatus;
        if (cuisines !== undefined) updateFields.cuisines = cuisines;
        if (operatingHours !== undefined) {
            let parsedHours = operatingHours;
            if (typeof parsedHours === "string") {
                try { parsedHours = JSON.parse(parsedHours); } catch {}
            }
            if (parsedHours && typeof parsedHours === "object") {
                updateFields.operatingHours = {
                    open: parsedHours.open || restaurantToUpdate.operatingHours?.open || "09:00",
                    close: parsedHours.close || restaurantToUpdate.operatingHours?.close || "22:00"
                };
            }
        }

        // Handle file uploads (image, logo, gallery) from multer
        if (req.files && typeof req.files === "object" && !Array.isArray(req.files)) {
            const filesObj = req.files as { [fieldname: string]: Express.Multer.File[] };
            
            const imageFile = filesObj["image"]?.[0];
            if (imageFile) {
                // Fire-and-forget old asset deletion — user doesn't need to wait for cleanup
                if (restaurantToUpdate.image?.publicId) {
                    safeDeleteCloudinary(restaurantToUpdate.image.publicId);
                }
                updateFields.image = await uploadToCloudinary(imageFile.buffer, "restaurants");
            }

            const logoFile = filesObj["logo"]?.[0];
            if (logoFile) {
                // Fire-and-forget old asset deletion
                if (restaurantToUpdate.logo?.publicId) {
                    safeDeleteCloudinary(restaurantToUpdate.logo.publicId);
                }
                updateFields.logo = await uploadToCloudinary(logoFile.buffer, "restaurants");
            }

            const galleryFiles = filesObj["gallery"];
            if (galleryFiles && galleryFiles.length > 0) {
                // Delete old gallery images safely in parallel
                if (restaurantToUpdate.gallery && restaurantToUpdate.gallery.length > 0) {
                    await Promise.all(
                        (restaurantToUpdate.gallery as any[]).filter(img => img.publicId)
                            .map(img => safeDeleteCloudinary(img.publicId))
                    );
                }
                // Upload new gallery images in parallel
                const galleryUrls = await Promise.all(
                    galleryFiles.map(file => uploadToCloudinary(file.buffer, "restaurants"))
                );
                updateFields.gallery = galleryUrls;
            }
        }

        const restaurant = await Restaurant.findByIdAndUpdate(
            req.params.id,
            updateFields,
            { new: true, runValidators: true }
        );

        if (restaurant) {
            // Invalidate cache
            await restaurantCacheService.invalidateRestaurantCache(restaurant._id.toString());

            if (updateFields.availabilityStatus !== undefined || updateFields.isActive !== undefined) {
                emitToRooms("customers", "restaurant_status_updated", {
                    restaurantId: restaurant._id.toString(),
                    availabilityStatus: restaurant.availabilityStatus,
                    isActive: restaurant.isActive,
                });
            }
        }

        res.status(200).json({
            success: true,
            message: "Restaurant updated successfully",
            restaurant
        });
    } catch (error: any) {
        res.status(500).json({ success: false, message: error.message });
    }
};

export const updateRestaurantStatus = async (req: Request, res: Response): Promise<void> => {
    try {
        const { status, isBlocked, commission, availabilityStatus, note, commissionNote } = req.body;

        const updateFields: any = {};
        if (status !== undefined) updateFields.status = status;
        if (isBlocked !== undefined) updateFields.isBlocked = isBlocked;
        if (availabilityStatus !== undefined) updateFields.availabilityStatus = availabilityStatus;

        const updateQuery: any = { $set: updateFields };

        if (commission !== undefined) {
            const commissionCheck = validateCommission(commission);
            if (!commissionCheck.isValid) {
                res.status(400).json({ success: false, message: commissionCheck.message });
                return;
            }

            const existingRestaurant = await Restaurant.findById(req.params.id).select("+commissionHistory");
            if (!existingRestaurant) {
                res.status(404).json({ success: false, message: "Restaurant not found" });
                return;
            }

            const oldCommission = existingRestaurant.commission ?? DEFAULT_COMMISSION_PERCENT;
            const newCommission = commissionCheck.value;
            updateFields.commission = newCommission;

            if (newCommission !== oldCommission) {
                const rawNote = note ?? commissionNote;
                const cleanNote = typeof rawNote === "string" && rawNote.trim().length > 0
                    ? rawNote.trim().slice(0, 500)
                    : undefined;

                const historyEntry: any = {
                    from: oldCommission,
                    to: newCommission,
                    changedBy: req.user?._id,
                    changedAt: new Date()
                };
                if (cleanNote) {
                    historyEntry.note = cleanNote;
                }

                updateQuery.$push = {
                    commissionHistory: {
                        $each: [historyEntry],
                        $slice: -20
                    }
                };
            }
        }

        const restaurant = await Restaurant.findByIdAndUpdate(
            req.params.id,
            updateQuery,
            { new: true, runValidators: true }
        ).select("+commissionHistory").populate("owner", "name email");

        if (!restaurant) {
            res.status(404).json({ success: false, message: "Restaurant not found" });
            return;
        }

        // Invalidate cache
        await restaurantCacheService.invalidateRestaurantCache(restaurant._id.toString());

        emitToRooms("customers", "restaurant_status_updated", {
            restaurantId: restaurant._id.toString(),
            availabilityStatus: restaurant.availabilityStatus,
            isActive: restaurant.isActive,
        });

        const restObj: any = restaurant.toObject();
        restObj.commissionHistory = Array.isArray(restObj.commissionHistory)
            ? restObj.commissionHistory.slice(-5)
            : [];

        res.status(200).json({
            success: true,
            message: "Restaurant status updated successfully",
            restaurant: restObj
        });
    } catch (error: any) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// Delete a restaurant
export const deleteRestaurant = async (req: Request, res: Response): Promise<void> => {
    try {
        const restaurant = await Restaurant.findByIdAndDelete(req.params.id);

        if (!restaurant) {
            res.status(404).json({ success: false, message: "Restaurant not found" });
            return;
        }

        // Optional: Delete associated menu items when a restaurant is deleted
        await MenuItem.deleteMany({ restaurant: req.params.id });

        // Invalidate cache
        await restaurantCacheService.invalidateRestaurantCache(req.params.id as string);

        res.status(200).json({
            success: true,
            message: "Restaurant and associated menu items deleted successfully"
        });
    } catch (error: any) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// --- MENU ITEM OPERATIONS ---

// Add a menu item to a restaurant
export const addMenuItem = async (req: Request, res: Response): Promise<void> => {
    try {
        const { name, description, price, discountedPrice, isFeatured, prepTimeMinutes, spiceLevel, category, isAvailable, isVeg } = req.body;
        const restaurantId = req.params.restaurantId;

        const parsedPrice = Number(price);
        if (price === undefined || isNaN(parsedPrice) || parsedPrice < 0) {
            res.status(400).json({ success: false, message: "Price must be a valid non-negative number." });
            return;
        }

        const discountValidation = validateDiscountedPrice(discountedPrice, parsedPrice);
        if (!discountValidation.isValid) {
            res.status(400).json({ success: false, message: discountValidation.message });
            return;
        }

        const parsedPrepTime = (prepTimeMinutes !== undefined && prepTimeMinutes !== "") ? Number(prepTimeMinutes) : 15;
        if (isNaN(parsedPrepTime) || parsedPrepTime < 1) {
            res.status(400).json({ success: false, message: "Prep time must be at least 1 minute." });
            return;
        }

        const restaurant = await Restaurant.findById(restaurantId);
        if (!restaurant) {
            res.status(404).json({ success: false, message: "Restaurant not found" });
            return;
        }

        // Ownership check
        if (req.user?.role !== "admin" && restaurant.owner?.toString() !== req.user?._id?.toString()) {
            res.status(403).json({ success: false, message: "Unauthorized to modify this restaurant's menu" });
            return;
        }

        // Handle image uploads (parallel)
        let imageUrls: any[] = [];
        if (req.files && Array.isArray(req.files)) {
            imageUrls = await Promise.all(
                (req.files as Express.Multer.File[]).map(file => uploadToCloudinary(file.buffer, "products"))
            );
        }

        const newMenuItem = new MenuItem({
            restaurant: restaurantId,
            name,
            description,
            price: parsedPrice,
            discountedPrice: discountValidation.value,
            isFeatured: isFeatured === 'true' || isFeatured === true,
            prepTimeMinutes: parsedPrepTime,
            spiceLevel: ["none", "mild", "medium", "hot"].includes(spiceLevel) ? spiceLevel : "none",
            category,
            images: imageUrls,
            isAvailable: isAvailable === 'true' || isAvailable === true,
            isVeg: isVeg === 'true' || isVeg === true
        });

        await newMenuItem.save();

        // Invalidate menu and listings cache
        await restaurantCacheService.invalidateRestaurantCache(restaurantId as string);

        res.status(201).json({
            success: true,
            message: "Menu item added successfully",
            menuItem: newMenuItem
        });
    } catch (error: any) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// Get all menu items for a specific restaurant
export const getRestaurantMenuItems = async (req: Request, res: Response): Promise<void> => {
    try {
        const restaurantId = req.params.restaurantId as string;

        const cachedMenu = await restaurantCacheService.getCachedRestaurantMenu(restaurantId);
        if (cachedMenu) {
            res.status(200).json({
                success: true,
                count: cachedMenu.length,
                menuItems: cachedMenu
            });
            return;
        }

        const menuItems = await MenuItem.find({ restaurant: restaurantId }).lean();
        const normalizedMenuItems = menuItems.map((item: any) => ({
            ...item,
            images: Array.isArray(item.images) ? item.images.map((img: any) => img.url || img) : []
        }));

        // Cache the menu list
        await restaurantCacheService.cacheRestaurantMenu(restaurantId, normalizedMenuItems);

        res.status(200).json({
            success: true,
            count: normalizedMenuItems.length,
            menuItems: normalizedMenuItems
        });
    } catch (error: any) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// Update a menu item
export const updateMenuItem = async (req: Request, res: Response): Promise<void> => {
    try {
        const { name, description, price, discountedPrice, isFeatured, prepTimeMinutes, spiceLevel, category, isAvailable, isVeg, removedImages } = req.body;

        const menuItemToUpdate = await MenuItem.findById(req.params.menuItemId);
        if (!menuItemToUpdate) {
            res.status(404).json({ success: false, message: "Menu item not found" });
            return;
        }

        const restaurant = await Restaurant.findById(menuItemToUpdate.restaurant);
        if (req.user?.role !== "admin" && (!restaurant || restaurant.owner?.toString() !== req.user?._id?.toString())) {
            res.status(403).json({ success: false, message: "Unauthorized to modify this menu item" });
            return;
        }

        const parsedPrice = price !== undefined ? Number(price) : undefined;
        if (price !== undefined && (parsedPrice === undefined || isNaN(parsedPrice) || parsedPrice < 0)) {
            res.status(400).json({ success: false, message: "Price must be a valid non-negative number." });
            return;
        }

        const effectivePrice = parsedPrice !== undefined ? parsedPrice : menuItemToUpdate.price;
        const unsetFields: any = {};
        let finalDiscountedPrice: number | undefined = undefined;
        let shouldUpdateDiscount = false;

        if (discountedPrice !== undefined) {
            const discountValidation = validateDiscountedPrice(discountedPrice, effectivePrice);
            if (!discountValidation.isValid) {
                res.status(400).json({ success: false, message: discountValidation.message });
                return;
            }
            shouldUpdateDiscount = true;
            if (discountValidation.value === undefined) {
                unsetFields.discountedPrice = 1;
            } else {
                finalDiscountedPrice = discountValidation.value;
            }
        } else if (parsedPrice !== undefined && menuItemToUpdate.discountedPrice !== undefined && Number(menuItemToUpdate.discountedPrice) > 0) {
            if (Number(menuItemToUpdate.discountedPrice) >= effectivePrice) {
                res.status(400).json({ success: false, message: "Discounted price must be lower than the price" });
                return;
            }
        }

        // Process removed images
        let removedImagesList: string[] = [];
        if (removedImages) {
            if (Array.isArray(removedImages)) {
                removedImagesList = removedImages;
            } else if (typeof removedImages === "string") {
                try {
                    const parsed = JSON.parse(removedImages);
                    if (Array.isArray(parsed)) removedImagesList = parsed;
                    else removedImagesList = [removedImages];
                } catch {
                    removedImagesList = [removedImages];
                }
            }
        }

        let remainingImages = (menuItemToUpdate.images || []) as any[];
        if (removedImagesList.length > 0) {
            const imagesToDelete = remainingImages.filter(img => {
                const urlMatch = img.url && removedImagesList.includes(img.url);
                const publicIdMatch = img.publicId && removedImagesList.includes(img.publicId);
                const stringMatch = typeof img === "string" && removedImagesList.includes(img);
                return urlMatch || publicIdMatch || stringMatch;
            });

            await Promise.all(
                imagesToDelete.filter(img => img.publicId).map(img => safeDeleteCloudinary(img.publicId))
            );

            remainingImages = remainingImages.filter(img => !imagesToDelete.includes(img));
        }

        // Upload newly attached images
        let newlyUploadedImages: any[] = [];
        if (req.files && Array.isArray(req.files) && req.files.length > 0) {
            newlyUploadedImages = await Promise.all(
                (req.files as Express.Multer.File[]).map(file => uploadToCloudinary(file.buffer, "products"))
            );
        }

        const finalImages = [...remainingImages, ...newlyUploadedImages];

        const updateFields: any = { 
            name, 
            description, 
            price: price !== undefined ? parsedPrice : undefined, 
            category, 
            images: finalImages, 
            isAvailable: isAvailable !== undefined ? (isAvailable === 'true' || isAvailable === true) : undefined,
            isVeg: isVeg !== undefined ? (isVeg === 'true' || isVeg === true) : undefined
        };

        if (shouldUpdateDiscount && finalDiscountedPrice !== undefined) {
            updateFields.discountedPrice = finalDiscountedPrice;
        }

        if (isFeatured !== undefined) {
            updateFields.isFeatured = isFeatured === 'true' || isFeatured === true;
        }

        if (prepTimeMinutes !== undefined && prepTimeMinutes !== "") {
            const parsedPrepTime = Number(prepTimeMinutes);
            if (isNaN(parsedPrepTime) || parsedPrepTime < 1) {
                res.status(400).json({ success: false, message: "Prep time must be at least 1 minute." });
                return;
            }
            updateFields.prepTimeMinutes = parsedPrepTime;
        }

        if (spiceLevel !== undefined) {
            updateFields.spiceLevel = ["none", "mild", "medium", "hot"].includes(spiceLevel) ? spiceLevel : "none";
        }

        const updateQuery: any = { ...updateFields };
        if (Object.keys(unsetFields).length > 0) {
            updateQuery.$unset = unsetFields;
        }

        const updatedMenuItem = await MenuItem.findByIdAndUpdate(
            req.params.menuItemId,
            updateQuery,
            { new: true, runValidators: true }
        );

        if (updatedMenuItem) {
            if (unsetFields.discountedPrice) {
                updatedMenuItem.discountedPrice = undefined;
            }
            // Invalidate restaurant menu cache
            await restaurantCacheService.invalidateRestaurantCache(updatedMenuItem.restaurant.toString());
        }

        res.status(200).json({
            success: true,
            message: "Menu item updated successfully",
            menuItem: updatedMenuItem
        });
    } catch (error: any) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// Delete a menu item
export const deleteMenuItem = async (req: Request, res: Response): Promise<void> => {
    try {
        const menuItem = await MenuItem.findById(req.params.menuItemId);

        if (!menuItem) {
            res.status(404).json({ success: false, message: "Menu item not found" });
            return;
        }

        const restaurant = await Restaurant.findById(menuItem.restaurant);
        if (req.user?.role !== "admin" && (!restaurant || restaurant.owner?.toString() !== req.user?._id?.toString())) {
            res.status(403).json({ success: false, message: "Unauthorized to delete this menu item" });
            return;
        }

        if (menuItem.images && menuItem.images.length > 0) {
            await Promise.all(
                (menuItem.images as any[]).filter(img => img.publicId)
                    .map(img => safeDeleteCloudinary(img.publicId))
            );
        }
        
        const restId = menuItem.restaurant.toString();
        await MenuItem.findByIdAndDelete(req.params.menuItemId);

        // Invalidate restaurant menu cache
        await restaurantCacheService.invalidateRestaurantCache(restId);

        res.status(200).json({
            success: true,
            message: "Menu item deleted successfully"
        });
    } catch (error: any) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// Get all restaurants for Admin (including full compliance, KYC, bankDetails, and last 5 commissionHistory entries)
export const getAllRestaurantsAdmin = async (req: Request, res: Response): Promise<void> => {
    try {
        const restaurants = await Restaurant.find({})
            .select("+commissionHistory")
            .sort({ createdAt: -1 })
            .lean();

        const normalized = restaurants.map((r: any) => ({
            ...r,
            commissionHistory: Array.isArray(r.commissionHistory) ? r.commissionHistory.slice(-5) : []
        }));

        res.status(200).json({ success: true, count: normalized.length, restaurants: normalized });
    } catch (error: any) {
        res.status(500).json({ success: false, message: error.message });
    }
};

