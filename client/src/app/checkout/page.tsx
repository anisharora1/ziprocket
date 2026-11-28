"use client";
import Link from "next/link";
import { useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { useCart } from "@/context/CartContext";
import { useAuth } from "@/context/AuthContext";
import { useLocation } from "@/context/LocationContext";
import { apiClient } from "@/services/api";
import { getHighAccuracyGPSFix } from "@/utils/geolocation";
import { usePlatform } from "@/context/PlatformContext";
import { useSocket } from "@/context/SocketContext";
import OptimizedImage from "@/components/OptimizedImage";
import dynamic from "next/dynamic";
import {
    MdRemoveShoppingCart,
    MdCheckCircle,
    MdError,
    MdWarning,
    MdLocationOff,
    MdClose,
    MdArrowForward,
    MdBlock,
    MdTipsAndUpdates,
    MdEditLocation,
    MdArrowBack,
    MdHome,
    MdEdit,
    MdSchedule,
    MdCelebration,
    MdLocalShipping,
    MdShoppingBag,
    MdFastfood,
    MdSell,
    MdChevronRight,
    MdAccountBalanceWallet,
    MdPayments,
    MdThunderstorm,
    MdWork,
    MdHomeWork,
    MdMyLocation,
    MdMic,
    MdMicOff,
    MdSync,
    MdSave,
    MdInfo,
    MdLocationOn,
    MdDescription,
    MdAdd,
} from "react-icons/md";

const LocationSelectorModal = dynamic(() => import("@/components/LocationSelectorModal"), { ssr: false });

interface BillDetails {
    success?: boolean;
    isDeliverable?: boolean;
    reason?: string;
    zoneId?: string;
    zoneName?: string;
    itemTotal: number;
    foodItemTotal?: number;
    groceryItemTotal?: number;
    multiVendorFee?: number;
    foodShortfall?: number;
    grocerShortfall?: number;
    minOrderValueFood?: number;
    minOrderValueGrocery?: number;
    deliveryFee: number;
    standardDeliveryFee?: number;
    baseDeliveryCharge?: number;
    freeDeliveryDiscount?: number;
    farAwayFee?: number;
    farAwayBandLabel?: string;
    farAwayFromKm?: number | null;
    farDistanceFeeActive?: boolean;
    deliveryTotalBeforeDiscount?: number;
    deliveryDiscount?: number;
    freeDeliveryThreshold?: number;
    smallOrderFee: number;
    platformFee: number;
    packagingCharge: number;
    convenienceFee: number;
    gst: number;
    surgeCharge: number;
    grandTotal: number;
    distanceKm?: number;
    durationMinutes?: number;
    discountAmount?: number;
    couponApplied?: boolean;
    couponError?: string;
    minOrderValue?: number;
    isBelowMinimum?: boolean;
    amountNeededForMinOrder?: number;
}

const getFeasibilityErrorMessage = (reason?: string, fallbackMessage?: string): string => {
    switch (reason) {
        case "outside_radius":
            return "Delivery address is outside the maximum delivery radius for this vendor.";
        case "outside_zone":
            return "Selected location lies outside our operational delivery zones.";
        case "invalid_location":
            return "Please provide valid delivery coordinates. Select your location on the map.";
        case "restaurant_location_unverified":
            return "Restaurant location is unverified. Delivery cannot be fulfilled at this time.";
        default:
            return fallbackMessage || "Selected location is currently not serviceable for delivery.";
    }
};

export default function CheckoutPage() {
    const router = useRouter();
    const [placingOrder, setPlacingOrder] = useState(false);
    const [showDeliveryBreakdown, setShowDeliveryBreakdown] = useState(false);
    const deliveryBreakdownTriggerRef = useRef<HTMLButtonElement | null>(null);
    const deliveryBreakdownOkayRef = useRef<HTMLButtonElement | null>(null);

    const closeDeliveryBreakdown = () => {
        setShowDeliveryBreakdown(false);
        setTimeout(() => deliveryBreakdownTriggerRef.current?.focus(), 0);
    };

    useEffect(() => {
        if (!showDeliveryBreakdown) return;
        deliveryBreakdownOkayRef.current?.focus();
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                closeDeliveryBreakdown();
            }
        };
        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, [showDeliveryBreakdown]);
    // Prevents the empty-cart early return from firing after clearCart() is called on success.
    // Without this, React re-renders → cart.items.length===0 → empty-cart screen replaces the success overlay.
    const [orderPlaced, setOrderPlaced] = useState(false);
    const { cart, clearCart } = useCart();
    const {
        settings,
        isPlatformCurrentlyOpen,
        getPlatformStatusMessage,
        isGroceryCurrentlyOpen,
        getGroceryStatusMessage
    } = usePlatform();

    const { socket } = useSocket();
    const [vendorAvailability, setVendorAvailability] = useState<string>("open");

    useEffect(() => {
        if (!socket) return;
        const handleStatusUpdate = (data: { restaurantId: string; availabilityStatus: string; isActive: boolean }) => {
            if (cart.orderType === 'food' && cart.vendorId === data.restaurantId) {
                if (data.isActive === false || data.availabilityStatus === "closed" || data.availabilityStatus === "disabled") {
                    setVendorAvailability(data.availabilityStatus === "disabled" ? "disabled" : "closed");
                } else {
                    setVendorAvailability("open");
                }
            }
        };
        socket.on("restaurant_status_updated", handleStatusUpdate);
        return () => {
            socket.off("restaurant_status_updated", handleStatusUpdate);
        };
    }, [socket, cart.vendorId, cart.orderType]);

    useEffect(() => {
        const fetchVendorStatus = async () => {
            if (cart.orderType === 'food' && cart.vendorId) {
                try {
                    const res = await apiClient.get(`/restaurants/${cart.vendorId}`);
                    if (res.data.success && res.data.restaurant) {
                        const rest = res.data.restaurant;
                        if (rest.isActive === false || rest.availabilityStatus === "closed" || rest.availabilityStatus === "disabled" || rest.isCurrentlyOpen === false) {
                            setVendorAvailability(rest.availabilityStatus === "disabled" ? "disabled" : "closed");
                        } else {
                            setVendorAvailability("open");
                        }
                    }
                } catch (err) {
                    console.error("Failed to check restaurant status in checkout:", err);
                }
            }
        };
        fetchVendorStatus();
    }, [cart.vendorId, cart.orderType]);

    const platformMsg = getPlatformStatusMessage();
    const isCheckoutDisabled = (() => {
        if (platformMsg) return true;
        if (cart.orderType === "grocery" && !isGroceryCurrentlyOpen()) return true;
        if (cart.orderType === "food" && vendorAvailability !== "open") return true;
        return false;
    })();

    const checkoutDisabledMessage = (() => {
        if (platformMsg) return platformMsg;
        if (cart.orderType === "grocery") {
            return "Grocery ordering is currently unavailable. Please try again later.";
        }
        if (cart.orderType === "food" && vendorAvailability !== "open") {
            return vendorAvailability === "disabled"
                ? "This restaurant is temporarily disabled."
                : "This restaurant is currently closed.";
        }
        return null;
    })();

    // ── Notification Card Overlay System ──────────────────────────────────────
    type NotifType = 'success' | 'error' | 'warning' | 'zone';
    interface NotifCard { type: NotifType; title: string; message: string; onAction?: () => void; actionLabel?: string; redirectTo?: string; redirectDelay?: number; }
    const [notifCard, setNotifCard] = useState<NotifCard | null>(null);
    const showCard = (card: NotifCard) => setNotifCard(card);
    const closeCard = () => setNotifCard(null);

    // ── Out-of-Zone Overlay Card ───────────────────────────────────────────────
    const [showOutOfZoneOverlay, setShowOutOfZoneOverlay] = useState(false);
    const [activeZones, setActiveZones] = useState<string[]>([]);
    const [paymentMethod, setPaymentMethod] = useState<'COD' | 'ONLINE'>('COD');
    const { user } = useAuth();
    const {
        location: userCoords,
        address: userAddress,
        pincode: userPincode,
        city: userCity,
        deliveryAddress: userDeliveryAddress,
        savedAddresses,
        selectedAddressId,
        setSelectedAddress,
        loadSavedAddresses
    } = useLocation();

    // Custom address overrides during checkout review
    const [isAddressEditModalOpen, setIsAddressEditModalOpen] = useState(false);
    const [editedPhone, setEditedPhone] = useState("");
    const [editedPincode, setEditedPincode] = useState("");
    const [editError, setEditError] = useState<string | null>(null);
    const [validatingEdit, setValidatingEdit] = useState(false);

    // Swiggy-style checkout address states
    const [checkoutAddressStep, setCheckoutAddressStep] = useState<'select' | 'form'>('select');
    const [floor, setFloor] = useState("");
    const [addressLabel, setAddressLabel] = useState<string>('Home');
    const [isLocationModalOpen, setIsLocationModalOpen] = useState(false);
    const [showInstructions, setShowInstructions] = useState(false);

    // Rural friendly address fields
    const [village, setVillage] = useState("");
    const [mohalla, setMohalla] = useState("");
    const [landmark, setLandmark] = useState("");
    const [houseNo, setHouseNo] = useState("");
    const [street, setStreet] = useState("");
    const [instructions, setInstructions] = useState("");
    const [gpsCoords, setGpsCoords] = useState<{ lat: number; lng: number } | null>(null);
    const [detectingGps, setDetectingGps] = useState(false);
    const [listeningField, setListeningField] = useState<string | null>(null);

    const [customAddressText, setCustomAddressText] = useState<string | null>(null);
    const [customPhone, setCustomPhone] = useState<string | null>(null);
    const [customCoords, setCustomCoords] = useState<{ lat: number; lng: number } | null>(null);
    const [customPincode, setCustomPincode] = useState<string | null>(null);
    const [customDeliveryAddress, setCustomDeliveryAddress] = useState<any | null>(null);

    // ── Coupon system states ────────────────────────────────────────────────────
    const [appliedCouponCode, setAppliedCouponCode] = useState<string>("");
    const [couponInputText, setCouponInputText] = useState<string>("");
    const [couponError, setCouponError] = useState<string | null>(null);
    const [couponSuccessMessage, setCouponSuccessMessage] = useState<string | null>(null);
    const [availableCoupons, setAvailableCoupons] = useState<any[]>([]);
    const [unapplicableCoupons, setUnapplicableCoupons] = useState<any[]>([]);
    const [isCouponDrawerOpen, setIsCouponDrawerOpen] = useState(false);
    const [applyingCoupon, setApplyingCoupon] = useState(false);

    const calculateHaversine = (lat1: number, lon1: number, lat2: number, lon2: number) => {
        const R = 6371; // km
        const dLat = (lat2 - lat1) * (Math.PI / 180);
        const dLon = (lon2 - lon1) * (Math.PI / 180);
        const a =
            Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(lat1 * (Math.PI / 180)) * Math.cos(lat2 * (Math.PI / 180)) *
            Math.sin(dLon / 2) * Math.sin(dLon / 2);
        const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
        return R * c;
    };

    const handleVoiceInput = (fieldName: string, setter: (val: string) => void) => {
        const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
        if (!SpeechRecognition) {
            alert("Aapke browser mein voice typing support nahi hai. Kripya manually type karein.");
            return;
        }

        try {
            const recognition = new SpeechRecognition();
            recognition.lang = "hi-IN"; // Set language to Hindi/Indian English
            recognition.interimResults = false;
            recognition.maxAlternatives = 1;

            setListeningField(fieldName);

            recognition.onstart = () => { };

            recognition.onresult = (event: any) => {
                const speechToText = event.results[0][0].transcript;
                setter(speechToText);
            };

            recognition.onerror = (err: any) => {
                if (process.env.NODE_ENV !== "production") {
                    console.error("Speech recognition error:", err);
                }
                alert("Awaaz samajh nahi aayi. Kripya dobara bolein.");
                setListeningField(null);
            };

            recognition.onend = () => {
                setListeningField(null);
            };

            recognition.start();
        } catch (e) {
            console.error("Speech recognition initialization failed:", e);
            setListeningField(null);
        }
    };

    const handleDetectGPS = () => {
        if (!navigator.geolocation) {
            return setEditError("Aapke browser mein GPS kaam nahi kar raha hai.");
        }

        setDetectingGps(true);
        setEditError(null);

        navigator.geolocation.getCurrentPosition(
            async (position) => {
                const { latitude, longitude } = position.coords;
                setGpsCoords({ lat: latitude, lng: longitude });

                try {
                    // Call reverse geocode wrapper securely on backend
                    const res = await apiClient.get(`/locations/reverse-geocode?lat=${latitude}&lng=${longitude}`);
                    if (res.data.success) {
                        const details = res.data.details;
                        if (details.pincode) {
                            setEditedPincode(details.pincode);
                        }
                        if (details.city) {
                            setVillage(details.city);
                        }
                        if (details.fullAddress) {
                            const components = details.fullAddress.split(", ");
                            if (components.length > 1) {
                                setMohalla(components[0] + ", " + components[1]);
                            }
                        }
                    }
                } catch (err: any) {
                    console.error("GPS Reverse Geocode failed, attempting Nominatim client fallback:", err);
                    try {
                        const nomRes = await fetch(`https://nominatim.openstreetmap.org/reverse?lat=${latitude}&lon=${longitude}&format=json`, {
                            headers: { "User-Agent": "ZipRocket/1.0" }
                        });
                        const nomData = await nomRes.json();
                        if (nomData && nomData.address) {
                            const addr = nomData.address;
                            const rPincode = addr.postcode || "";
                            const rVillage = addr.village || addr.suburb || addr.town || addr.city || "";
                            const rDistrict = addr.county || addr.district || "";

                            if (rPincode) setEditedPincode(rPincode);
                            if (rVillage) setVillage(rVillage);
                            if (rDistrict) setMohalla(rDistrict);
                        }
                    } catch (nominatimErr) {
                        console.error("Nominatim reverse geocode fallback failed too:", nominatimErr);
                    }
                } finally {
                    setDetectingGps(false);
                }
            },
            (error) => {
                console.error("GPS error:", error);
                setEditError("GPS location nahi mil saka. Kripya phone ki location permission on karein.");
                setDetectingGps(false);
            },
            { enableHighAccuracy: true, timeout: 10000 }
        );
    };

    const handleOpenAddressEditModal = () => {
        setEditError(null);
        setGpsCoords(customCoords || userCoords || null);
        setEditedPhone(customPhone || user?.phone || "");
        setEditedPincode(customPincode || userPincode || "");

        // Prefill locality and village from context / active location
        setMohalla(userAddress || "");
        setVillage(userCity || "");

        // Floor and House No
        setHouseNo("");
        setFloor("");
        setStreet("");
        setLandmark("");
        setInstructions("");
        setAddressLabel("Home");
        setShowInstructions(false);

        if (savedAddresses.length > 0) {
            setCheckoutAddressStep('select');
        } else {
            setCheckoutAddressStep('form');
        }
        setIsAddressEditModalOpen(true);
    };

    // Auto-sync context coordinates and address changes to form inputs
    useEffect(() => {
        if (isAddressEditModalOpen && checkoutAddressStep === 'form') {
            if (userAddress) setMohalla(userAddress);
            if (userCity) setVillage(userCity);
            if (userPincode) setEditedPincode(userPincode);
            if (userCoords) setGpsCoords(userCoords);
        }
    }, [userAddress, userCity, userPincode, userCoords, isAddressEditModalOpen, checkoutAddressStep]);

    const handleSelectSavedAddress = async (addr: any) => {
        await setSelectedAddress(addr);
        // Clear overrides
        setCustomAddressText(null);
        setCustomPhone(null);
        setCustomCoords(null);
        setCustomPincode(null);
        setCustomDeliveryAddress(null);
        setIsAddressEditModalOpen(false);
    };

    const handleSaveAddressEdit = async () => {
        if (!mohalla.trim()) return setEditError("Area / Locality zaroori hai. Location select karne ke liye 'Change' par click karein.");
        if (!village.trim()) return setEditError("Gaon / Shehar (Village/City) enter karein.");
        if (!houseNo.trim()) return setEditError("Building / Floor / Makan No. enter karein.");
        if (!editedPhone.trim()) return setEditError("Mobile number daalna zaroori hai.");
        if (editedPhone.length < 10) return setEditError("Kripya sahi 10-digit mobile number enter karein.");

        // Landmark defaults to "N/A" if empty to satisfy backend validation
        const finalLandmark = landmark.trim() || "N/A";

        // Combine house number and floor if floor is entered
        const combinedHouseNo = floor.trim() ? `${houseNo.trim()}, Floor: ${floor.trim()}` : houseNo.trim();

        const addressTextVal = [
            combinedHouseNo ? `House/Flat No: ${combinedHouseNo}` : "",
            street.trim() ? `Road: ${street.trim()}` : "",
            mohalla.trim() ? `${mohalla.trim()}` : "",
            village.trim() ? `Village: ${village.trim()}` : "",
            finalLandmark && finalLandmark !== "N/A" ? `Near: ${finalLandmark}` : ""
        ].filter(Boolean).join(", ");

        setValidatingEdit(true);
        setEditError(null);

        const activeLat = gpsCoords?.lat ?? userCoords?.lat;
        const activeLng = gpsCoords?.lng ?? userCoords?.lng;

        if (activeLat === undefined || activeLng === undefined) {
            setEditError("Location coordinates missing hain. Kripya location dobara select karein.");
            setValidatingEdit(false);
            return;
        }

        const payload = {
            label: addressLabel === "Office" || addressLabel === "Work" ? "Work" : addressLabel === "House" || addressLabel === "Home" ? "Home" : addressLabel,
            location: { lat: activeLat, lng: activeLng },
            deliveryAddress: {
                houseNumber: combinedHouseNo,
                street: street.trim(),
                locality: mohalla.trim(),
                village: village.trim(),
                landmark: finalLandmark,
                pincode: editedPincode,
                instructions: instructions.trim()
            },
            isDefault: false
        };

        const token = localStorage.getItem('token');
        if (token) {
            try {
                const res = await apiClient.post("/addresses", payload);
                if (res.data.success) {
                    await loadSavedAddresses();
                    // Select the newly created address
                    await setSelectedAddress(res.data.address);
                    // Clear overrides in checkout state
                    setCustomAddressText(null);
                    setCustomPhone(null);
                    setCustomCoords(null);
                    setCustomPincode(null);
                    setCustomDeliveryAddress(null);
                    setIsAddressEditModalOpen(false);
                }
            } catch (err: any) {
                console.error("Failed to save address:", err);
                setEditError(err.response?.data?.message || "Address save nahi ho paya. Kripya dobara try karein.");
            } finally {
                setValidatingEdit(false);
            }
        } else {
            // Guest Flow
            const guestAddress: any = {
                _id: "guest-manual-coords",
                label: addressLabel === "Office" ? "Work" : addressLabel,
                location: { lat: activeLat, lng: activeLng },
                deliveryAddress: payload.deliveryAddress,
                fullAddress: addressTextVal,
                pincode: editedPincode || "000000",
                city: village || "Unknown",
                state: "Punjab",
                deliveryZone: billDetails?.zoneId || null,
                isDefault: false
            };
            await setSelectedAddress(guestAddress);
            setCustomAddressText(addressTextVal);
            setCustomPhone(editedPhone);
            setCustomCoords({ lat: activeLat, lng: activeLng });
            setCustomPincode(editedPincode);
            setCustomDeliveryAddress(payload.deliveryAddress);
            setIsAddressEditModalOpen(false);
            setValidatingEdit(false);
        }
    };

    const itemTotal =
        (cart.items || []).reduce((sum, item) => sum + ((Number(item?.price) || 0) * (Number(item?.quantity) || 1)), 0) +
        (cart.groceryItems || []).reduce((sum, item) => sum + ((Number(item?.price) || 0) * (Number(item?.quantity) || 1)), 0);

    // Single source of truth for target coordinates across bill calculation and order submission
    const targetCoords = customCoords || userCoords || null;
    const hasValidLocation = Boolean(
        targetCoords &&
        typeof targetCoords.lat === 'number' &&
        typeof targetCoords.lng === 'number' &&
        Number.isFinite(targetCoords.lat) &&
        Number.isFinite(targetCoords.lng) &&
        Math.abs(targetCoords.lat) <= 90 &&
        Math.abs(targetCoords.lng) <= 180 &&
        !(targetCoords.lat === 0 && targetCoords.lng === 0)
    );
    const targetAddress = customAddressText || userAddress || "";
    const targetPincode = customPincode || userPincode || "";

    const [billDetails, setBillDetails] = useState<BillDetails | null>(null);
    const [loadingBill, setLoadingBill] = useState(false);
    const [checkoutError, setCheckoutError] = useState<string | null>(null);
    const [checkoutReason, setCheckoutReason] = useState<string | null>(null);

    useEffect(() => {
        const fetchBillDetails = async () => {
            if (cart.items.length === 0 && (cart.groceryItems?.length || 0) === 0) {
                setBillDetails(null);
                setLoadingBill(false);
                return;
            }

            // Do not call /delivery-zones/calculate-bill without a valid selected location
            if (!hasValidLocation || !targetCoords) {
                setBillDetails(null);
                setLoadingBill(false);
                setCheckoutError(null);
                setCheckoutReason(null);
                return;
            }

            try {
                setLoadingBill(true);
                setCheckoutError(null);
                setCheckoutReason(null);

                const isMixedOrder = Boolean(cart.isMixed || (cart.orderType === 'food' && (cart.groceryItems?.length || 0) > 0));

                const foodItems = isMixedOrder || cart.orderType === 'food' ? cart.items : [];
                const groceryItems = isMixedOrder
                    ? (cart.groceryItems || [])
                    : (cart.orderType === 'grocery' ? cart.items : []);

                const formattedFoodItems = foodItems.map(c => ({
                    menuItem: c.id.replace('food-', ''),
                    price: c.price,
                    quantity: c.quantity
                }));

                const formattedGroceryItems = groceryItems.map(c => ({
                    groceryItem: c.id.replace('groc-', ''),
                    price: c.price,
                    quantity: c.quantity
                }));

                const payload = {
                    vendorId: cart.orderType === 'food' ? cart.vendorId : 'grocery',
                    items: isMixedOrder ? formattedFoodItems : (cart.orderType === 'food' ? formattedFoodItems : formattedGroceryItems),
                    groceryItems: isMixedOrder ? formattedGroceryItems : undefined,
                    userLat: targetCoords.lat,
                    userLng: targetCoords.lng,
                    orderType: isMixedOrder ? 'mixed' : (cart.orderType || 'food'),
                    pincode: targetPincode,
                    address: {
                        fullAddress: targetAddress,
                        pincode: targetPincode,
                        lat: targetCoords.lat,
                        lng: targetCoords.lng
                    },
                    couponCode: appliedCouponCode || undefined,
                    userId: user?._id || undefined
                };
                const res = await apiClient.post("/delivery-zones/calculate-bill", payload);
                if (res.data.success && res.data.isDeliverable !== false) {
                    setBillDetails({
                        ...res.data,
                        isDeliverable: true
                    });
                    if (appliedCouponCode && res.data.couponError) {
                        setCouponError(res.data.couponError);
                        setCouponSuccessMessage(null);
                        setAppliedCouponCode("");
                    } else if (appliedCouponCode && res.data.couponApplied) {
                        setCouponSuccessMessage(`Coupon '${appliedCouponCode}' lag gaya! Badi bachat 🎉`);
                        setCouponError(null);
                    }
                    setCheckoutError(null);
                    setCheckoutReason(null);
                } else {
                    const reason = res.data.reason;
                    const message = getFeasibilityErrorMessage(reason, res.data.message);
                    setCheckoutError(message);
                    setCheckoutReason(reason || null);
                    setBillDetails(null);
                }
            } catch (err: any) {
                console.error("Failed to calculate dynamic checkout fares:", err);
                const reason = err.response?.data?.reason;
                const message = getFeasibilityErrorMessage(reason, err.response?.data?.message);
                setCheckoutError(message);
                setCheckoutReason(reason || null);
                setBillDetails(null);
            } finally {
                setLoadingBill(false);
            }
        };

        fetchBillDetails();
    }, [
        cart.items,
        cart.groceryItems,
        cart.isMixed,
        cart.vendorId,
        cart.orderType,
        targetCoords?.lat,
        targetCoords?.lng,
        hasValidLocation,
        targetAddress,
        targetPincode,
        appliedCouponCode,
        user?._id
    ]);

    useEffect(() => {
        const fetchAvailableCoupons = async () => {
            if (!billDetails?.zoneId) return;
            try {
                const res = await apiClient.post("/coupons/available", {
                    userId: user?._id,
                    subtotal: itemTotal,
                    zoneId: billDetails.zoneId,
                    restaurantId: cart.orderType === 'food' ? cart.vendorId : undefined,
                    orderType: cart.orderType || 'food'
                });
                if (res.data.success) {
                    setAvailableCoupons(res.data.applicable || []);
                    setUnapplicableCoupons(res.data.unapplicable || []);
                }
            } catch (err) {
                console.error("Failed to fetch available coupons:", err);
            }
        };
        fetchAvailableCoupons();
    }, [billDetails?.zoneId, itemTotal, user?._id, cart.orderType, cart.vendorId]);

    const handleApplyCoupon = async (code: string) => {
        if (!code.trim()) return;
        setApplyingCoupon(true);
        setCouponError(null);
        setCouponSuccessMessage(null);
        try {
            const res = await apiClient.post("/coupons/validate", {
                code: code.toUpperCase().trim(),
                userId: user?._id,
                subtotal: itemTotal,
                zoneId: billDetails?.zoneId,
                restaurantId: cart.orderType === 'food' ? cart.vendorId : undefined,
                orderType: cart.orderType || 'food'
            });

            if (res.data.success) {
                setAppliedCouponCode(res.data.couponCode);
                setCouponSuccessMessage(res.data.message);
                setCouponInputText("");
                setIsCouponDrawerOpen(false);
            }
        } catch (err: any) {
            console.error("Failed to apply coupon:", err);
            setCouponError(err.response?.data?.message || "Invalid coupon code.");
        } finally {
            setApplyingCoupon(false);
        }
    };

    const handleRemoveCoupon = () => {
        setAppliedCouponCode("");
        setCouponSuccessMessage(null);
        setCouponError(null);
    };

    // Dynamic values from server response only
    const serverDeliveryFee = billDetails?.deliveryFee !== undefined ? Number(billDetails.deliveryFee) : null;
    const farAwayFee = Number(billDetails?.farAwayFee) || 0;
    const surgeChargeVal = Number(billDetails?.surgeCharge) || 0;
    const standardDeliveryFee =
        billDetails?.standardDeliveryFee !== undefined
            ? Number(billDetails.standardDeliveryFee)
            : (serverDeliveryFee !== null ? Math.max(0, serverDeliveryFee - farAwayFee) : null);
    const isStandardFree = standardDeliveryFee === 0;
    const deliveryDiscount =
        billDetails?.deliveryDiscount !== undefined
            ? Number(billDetails.deliveryDiscount) || 0
            : (Number(billDetails?.freeDeliveryDiscount) || 0);
    const baseDeliveryCharge =
        billDetails?.baseDeliveryCharge !== undefined
            ? Number(billDetails.baseDeliveryCharge) || 0
            : Math.max(0, (standardDeliveryFee ?? 0) - surgeChargeVal + deliveryDiscount);
    const deliveryTotalBeforeDiscount =
        billDetails?.deliveryTotalBeforeDiscount !== undefined
            ? Number(billDetails.deliveryTotalBeforeDiscount) || 0
            : baseDeliveryCharge + surgeChargeVal + farAwayFee;
    const farAwayFromKm =
        billDetails?.farAwayFromKm !== undefined && billDetails?.farAwayFromKm !== null
            ? Number(billDetails.farAwayFromKm)
            : null;
    const serverGST = billDetails?.gst !== undefined ? Number(billDetails.gst) : null;
    const serverGrandTotal = billDetails?.grandTotal !== undefined ? Number(billDetails.grandTotal) : null;
    const serverDistanceKm = billDetails?.distanceKm !== undefined ? Number(billDetails.distanceKm) : null;
    const serverDurationMinutes = billDetails?.durationMinutes !== undefined ? Number(billDetails.durationMinutes) : null;

    const activeFreeDeliveryThreshold = Number(billDetails?.freeDeliveryThreshold) || 0;
    const amountNeededForFreeDelivery = activeFreeDeliveryThreshold - itemTotal;
    const isEligibleForFreeDeliveryNudge = (standardDeliveryFee ?? 0) > 0 && amountNeededForFreeDelivery > 0 && activeFreeDeliveryThreshold > 0;

    const isMixedOrder = Boolean(cart.isMixed || (cart.orderType === 'food' && (cart.groceryItems?.length || 0) > 0));
    const foodShortfall = billDetails?.foodShortfall !== undefined ? Number(billDetails.foodShortfall) : 0;
    const grocerShortfall = billDetails?.grocerShortfall !== undefined ? Number(billDetails.grocerShortfall) : 0;
    const hasPerPartShortfall = isMixedOrder && (foodShortfall > 0 || grocerShortfall > 0);

    const activeMinOrderValue = billDetails?.minOrderValue !== undefined ? Number(billDetails.minOrderValue) : (cart.orderType === 'food' ? (settings?.minOrderValueFood || 0) : (settings?.minOrderValueGrocery || 0));
    const isBelowMinimum = isMixedOrder
        ? hasPerPartShortfall
        : (billDetails?.isBelowMinimum !== undefined ? Boolean(billDetails.isBelowMinimum) : (activeMinOrderValue > 0 && itemTotal < activeMinOrderValue));
    const amountNeededForMinOrder = isMixedOrder
        ? (foodShortfall + grocerShortfall)
        : (billDetails?.amountNeededForMinOrder !== undefined ? Number(billDetails.amountNeededForMinOrder) : (isBelowMinimum ? Math.max(0, activeMinOrderValue - itemTotal) : 0));

    // Auto-redirect after notification card with a delay
    useEffect(() => {
        if (!notifCard?.redirectTo || !notifCard?.redirectDelay) return;
        const t = setTimeout(() => {
            setNotifCard(null);
            router.push(notifCard.redirectTo!);
        }, notifCard.redirectDelay);
        return () => clearTimeout(t);
    }, [notifCard]);

    // Dynamically inject Razorpay Checkout SDK Script
    const loadRazorpayScript = () => {
        return new Promise((resolve) => {
            if ((window as any).Razorpay) {
                resolve(true);
                return;
            }
            const script = document.createElement("script");
            script.src = "https://checkout.razorpay.com/v1/checkout.js";
            script.onload = () => resolve(true);
            script.onerror = () => resolve(false);
            document.body.appendChild(script);
        });
    };

    const handlePlaceOrder = async () => {
        if (isCheckoutDisabled) {
            showCard({
                type: 'error',
                title: 'Ordering Uplabdh Nahi Hai',
                message: checkoutDisabledMessage || 'Ordering abhi ke liye band hai.'
            });
            return;
        }
        if (cart.items.length === 0) {
            showCard({ type: 'warning', title: 'Cart Khali Hai', message: 'Order place karne se pehle kripya cart mein items jodein.' });
            return;
        }
        if (!user) {
            showCard({ type: 'error', title: 'Login Zaroori Hai', message: 'Order karne ke liye kripya pehle login karein.', onAction: () => router.push('/auth/login'), actionLabel: 'Login Karein' });
            return;
        }
        if (!hasValidLocation || !targetCoords) {
            showCard({
                type: 'warning',
                title: 'Address Zaroori Hai',
                message: 'Kripya delivery ke liye sahi address chunein ya naya address daalein.',
                onAction: () => handleOpenAddressEditModal(),
                actionLabel: 'Select Delivery Location'
            });
            return;
        }

        if (checkoutError || !billDetails || billDetails.isDeliverable !== true) {
            // Fetch active zones to show in overlay
            try {
                const zonesRes = await apiClient.get("/delivery-zones");
                const zones = zonesRes.data?.zones || zonesRes.data || [];
                setActiveZones(Array.isArray(zones)
                    ? zones.map((z: any) => z.name || z.zoneName).filter(Boolean)
                    : []);
            } catch { setActiveZones([]); }
            setShowOutOfZoneOverlay(true);
            return;
        }

        if (!targetAddress) {
            showCard({ type: 'warning', title: 'Address Zaroori Hai', message: 'Kripya delivery ke liye sahi address chunein ya naya address daalein.' });
            return;
        }

        // When ziprocket_location exists in localStorage, LocationContext skips fetching
        const savedAddressObj = selectedAddressId
            ? savedAddresses.find(a => a._id === selectedAddressId)
            : null;
        const savedDeliveryAddr = savedAddressObj?.deliveryAddress || null;
        const targetLocationSource = savedAddressObj?.locationSource || "manual";
        const targetDeliveryAddress = customDeliveryAddress || savedDeliveryAddr || userDeliveryAddress || undefined;

        if (!targetDeliveryAddress || !targetDeliveryAddress.houseNumber || !targetDeliveryAddress.landmark) {
            showCard({
                type: 'warning',
                title: 'Pura Address Zaroori Hai',
                message: 'Order place karne ke liye kripya apna pura delivery address (Makan No, Landmark, etc.) darj karein.',
                onAction: () => handleOpenAddressEditModal(),
                actionLabel: 'Address Details Daalein'
            });
            return;
        }

        setPlacingOrder(true);
        try {
            // Format items for backend schema
            const foodItems = isMixedOrder || cart.orderType === 'food' ? cart.items : [];
            const groceryItems = isMixedOrder
                ? (cart.groceryItems || [])
                : (cart.orderType === 'grocery' ? cart.items : []);

            const formattedFoodItems = foodItems.map(c => ({
                menuItem: c.id.replace('food-', ''),
                quantity: c.quantity,
                price: c.price
            }));

            const formattedGroceryItems = groceryItems.map(c => ({
                groceryItem: c.id.replace('groc-', ''),
                quantity: c.quantity,
                price: c.price
            }));

            // Handle COD Path directly
            if (paymentMethod === "COD") {
                const orderRes = await apiClient.post("/orders", {
                    user: user._id,
                    restaurant: isMixedOrder || cart.orderType === 'food' ? cart.vendorId : undefined,
                    items: isMixedOrder ? formattedFoodItems : (cart.orderType === 'food' ? formattedFoodItems : formattedGroceryItems),
                    groceryItems: isMixedOrder ? formattedGroceryItems : undefined,
                    totalAmount: Number(billDetails.grandTotal) + (billDetails.discountAmount || 0),
                    deliveryCharge: Number(billDetails.deliveryFee) || 0,
                    paymentMethod: "COD",
                    distance: Number(billDetails.distanceKm) || 0,
                    address: {
                        fullAddress: targetAddress,
                        lat: targetCoords.lat,
                        lng: targetCoords.lng,
                        locationSource: targetLocationSource,
                        deliveryAddress: targetDeliveryAddress
                    },
                    phone: customPhone || user?.phone || "",
                    orderType: isMixedOrder ? "mixed" : cart.orderType,
                    couponCode: appliedCouponCode || undefined
                });

                setOrderPlaced(true);
                clearCart();
                const checkoutGroupId = orderRes.data?.checkoutGroupId;
                const targetUrl = checkoutGroupId ? `/orders?groupId=${checkoutGroupId}` : '/orders';
                showCard({
                    type: 'success',
                    title: '🎉 Order Confirm Ho Gaya!',
                    message: isMixedOrder
                        ? 'Aapka Mixed Food & Grocery order successfully place ho gaya hai. Aap ise Orders section mein live track kar sakte hain.'
                        : 'Aapka Cash on Delivery order successfully place ho gaya hai. Aap ise Orders section mein live track kar sakte hain.',
                    onAction: () => router.push(targetUrl),
                    actionLabel: 'Order Track Karein',
                    redirectTo: targetUrl,
                    redirectDelay: 2500
                });
                return;
            }

            // Handle ONLINE Path - No Order document is created until payment is genuinely verified
            const sdkLoaded = await loadRazorpayScript();
            if (!sdkLoaded) {
                showCard({ type: 'error', title: 'Payment Gateway Error', message: 'Payment gateway load nahi ho saka. Kripya apna internet connection check karein aur dobara try karein.' });
                setPlacingOrder(false);
                return;
            }

            // 1. Create a temporary PaymentIntent session on backend (0 Order docs created)
            const intentRes = await apiClient.post("/payments/create-intent", {
                items: isMixedOrder ? formattedFoodItems : (cart.orderType === 'food' ? formattedFoodItems : formattedGroceryItems),
                groceryItems: isMixedOrder ? formattedGroceryItems : undefined,
                orderType: isMixedOrder ? "mixed" : cart.orderType,
                restaurant: isMixedOrder || cart.orderType === 'food' ? cart.vendorId : undefined,
                address: {
                    fullAddress: targetAddress,
                    lat: targetCoords.lat,
                    lng: targetCoords.lng,
                    locationSource: targetLocationSource,
                    deliveryAddress: targetDeliveryAddress
                },
                phone: customPhone || user?.phone || "",
                couponCode: appliedCouponCode || undefined
            });

            if (!intentRes.data.success) {
                throw new Error(intentRes.data.message || "Payment session create nahi ho saka.");
            }

            const { razorpayOrderId, amount, currency, key, checkoutGroupId: intentCheckoutGroupId } = intentRes.data;

            // 2. Open Interactive Razorpay Checkout Modal
            const options = {
                key: key,
                amount: amount,
                currency: currency,
                name: "ZipRocket",
                description: isMixedOrder ? "Mixed Food & Grocery Order" : (cart.orderType === 'food' ? "Food Delivery Order" : "Grocery Basket Order"),
                image: "/icon-512x512.png",
                order_id: razorpayOrderId,
                config: {
                    display: {
                        blocks: {
                            upi: {
                                name: "Pay via UPI",
                                instruments: [
                                    {
                                        method: "upi",
                                        flows: ["collect", "intent", "qr"]
                                    }
                                ]
                            }
                        },
                        hide: [
                            { method: "card" },
                            { method: "netbanking" },
                            { method: "wallet" },
                            { method: "paylater" },
                            { method: "emi" }
                        ],
                        sequence: ["block.upi"],
                        preferences: {
                            show_default_blocks: false
                        }
                    }
                },
                handler: async function (response: any) {
                    try {
                        setPlacingOrder(true);

                        // 3. Cryptographic signature verification and atomic order creation
                        const verifyRes = await apiClient.post("/payments/verify", {
                            razorpayOrderId: response.razorpay_order_id,
                            razorpayPaymentId: response.razorpay_payment_id,
                            razorpaySignature: response.razorpay_signature
                        });

                        if (verifyRes.data.success) {
                            setOrderPlaced(true);
                            clearCart(); // ONLY place the cart clears — genuine confirmed success
                            const finalGroupId = verifyRes.data?.checkoutGroupId || intentCheckoutGroupId;
                            const targetUrl = finalGroupId ? `/orders?groupId=${finalGroupId}` : '/orders';
                            showCard({
                                type: 'success',
                                title: '✅ Payment Kamyab Rahi!',
                                message: isMixedOrder
                                    ? 'Aapka Mixed Food & Grocery order verify ho gaya hai aur taiyar kiya ja raha hai.'
                                    : 'Aapka payment verify ho gaya hai aur order prepare kiya ja raha hai. Aap live delivery track kar sakte hain.',
                                onAction: () => router.push(targetUrl),
                                actionLabel: 'Order Track Karein',
                                redirectTo: targetUrl,
                                redirectDelay: 3000
                            });
                        } else {
                            showCard({
                                type: 'error',
                                title: 'Payment Verification Fail',
                                message: 'Payment verify nahi ho paya. Kripya hamari support team se sampark karein.',
                                onAction: () => router.push('/orders'),
                                actionLabel: 'Orders Dekhein'
                            });
                        }
                    } catch (err: any) {
                        console.error("Signature verification error:", err);
                        showCard({
                            type: 'error',
                            title: 'Verification Mein Kharabi Aayi',
                            message: err.response?.data?.message || err.message || 'Verification ke dauraan dikkat aayi.',
                            onAction: () => router.push('/orders'),
                            actionLabel: 'Orders Dekhein'
                        });
                    } finally {
                        setPlacingOrder(false);
                    }
                },
                prefill: {
                    name: user.name || "",
                    email: user.email || "",
                    contact: user.phone || ""
                },
                theme: {
                    color: "#FF5C00" // Branded warm orange-red
                },
                modal: {
                    ondismiss: function () {
                        // User cancelled payment modal — nothing created in DB, cart remains intact
                        showCard({
                            type: 'warning',
                            title: 'Payment Cancel Ho Gaya',
                            message: 'Fikar na karein — aapke cart ke saare items bilkul safe hain. Dobara try karein ya Cash on Delivery select karein.'
                        });
                    }
                }
            };

            const paymentObject = new (window as any).Razorpay(options);
            paymentObject.on("payment.failed", function (response: any) {
                // Payment failure callback — cart remains intact
                showCard({
                    type: 'error',
                    title: 'Payment Fail Ho Gaya',
                    message: 'Aapka cart safe hai — kripya dobara payment try karein ya Cash on Delivery select karein.'
                });
            });

            setPlacingOrder(false); // Stop button animation before modal overlays
            paymentObject.open();


        } catch (error: any) {
            console.error("Order completion failure:", error);
            const serverReason = error.response?.data?.reason;
            const errMsg: string = serverReason
                ? getFeasibilityErrorMessage(serverReason, error.response?.data?.message)
                : (error.response?.data?.message || error.message || '');

            if (serverReason) {
                setCheckoutReason(serverReason);
            }

            // ── Backend delivery zone rejection → show beautiful overlay card ──
            const isZoneError =
                serverReason === "outside_zone" ||
                serverReason === "outside_radius" ||
                serverReason === "invalid_location" ||
                serverReason === "restaurant_location_unverified" ||
                errMsg.toLowerCase().includes('unavailable in your area') ||
                errMsg.toLowerCase().includes('outside') ||
                errMsg.toLowerCase().includes('delivery zone') ||
                errMsg.toLowerCase().includes('not serviceable') ||
                errMsg.toLowerCase().includes('geofence') ||
                errMsg.toLowerCase().includes('uplabdh nahi') ||
                errMsg.toLowerCase().includes('service area');

            if (isZoneError) {
                try {
                    const zonesRes = await apiClient.get("/delivery-zones");
                    const zones = zonesRes.data?.zones || zonesRes.data || [];
                    setActiveZones(Array.isArray(zones)
                        ? zones.map((z: any) => z.name || z.zoneName).filter(Boolean)
                        : []);
                } catch { setActiveZones([]); }
                setShowOutOfZoneOverlay(true);
            } else {
                showCard({ type: 'error', title: 'Order Place Nahi Ho Paya', message: errMsg || 'Kuch dikkat aayi hai. Kripya dobara koshish karein.' });
            }
            setPlacingOrder(false);
        }
    };

    // Only show empty-cart screen when the cart is genuinely empty and no order is in flight.
    // 'orderPlaced' prevents this from firing after clearCart() is called on success.
    // 'placingOrder' prevents it flashing during the async order API call.
    if (cart.items.length === 0 && !orderPlaced && !placingOrder) {
        return (
            <div className="bg-[#fcfcfc] min-h-screen flex flex-col items-center justify-center p-4">
                <MdRemoveShoppingCart className="text-[64px] text-slate-300 mb-4" />
                <h2 className="text-xl font-bold text-slate-700 mb-2">Aapka Cart Khali Hai</h2>
                <p className="text-slate-500 mb-6 text-center">Lagta hai aapne abhi tak koi item cart mein nahi joda hai.</p>
                <Link href="/" className="px-6 py-3 bg-[#FF5C00] text-white rounded-full font-medium shadow-md">
                    Shopping Shuru Karein
                </Link>
            </div>
        );
    }

    return (
        <div className="bg-[#fcfcfc] text-slate-900 pb-36 min-h-screen w-full font-sans">
            {/* ── Unified Notification Card Overlay ───────────────────────────── */}
            {notifCard && (() => {
                const cfgMap: Record<NotifType, { grad: string; iconComp: React.ComponentType<{ className?: string }>; btnGrad: string; btnShadow: string }> = {
                    success: {
                        grad: 'from-emerald-500 via-emerald-600 to-teal-600',
                        iconComp: MdCheckCircle,
                        btnGrad: 'from-emerald-500 to-emerald-600 hover:from-emerald-600 hover:to-teal-700',
                        btnShadow: 'shadow-emerald-200',
                    },
                    error: {
                        grad: 'from-[#FF5C00] via-[#FF5C00] to-[#e05200]',
                        iconComp: MdError,
                        btnGrad: 'from-[#FF5C00] to-[#e05200] hover:from-[#e05200] hover:to-[#c94700]',
                        btnShadow: 'shadow-orange-200',
                    },
                    warning: {
                        grad: 'from-amber-400 via-amber-500 to-orange-500',
                        iconComp: MdWarning,
                        btnGrad: 'from-amber-500 to-orange-500 hover:from-orange-500 hover:to-orange-600',
                        btnShadow: 'shadow-amber-200',
                    },
                    zone: {
                        grad: 'from-rose-500 via-rose-600 to-orange-600',
                        iconComp: MdLocationOff,
                        btnGrad: 'from-[#FF5C00] to-[#e05200] hover:from-[#e05200] hover:to-[#c84900]',
                        btnShadow: 'shadow-orange-200',
                    },
                };
                const c = cfgMap[notifCard.type];
                const IconComp = c.iconComp;
                return (
                    <div
                        className="fixed inset-0 z-[200] flex items-end sm:items-center justify-center"
                        style={{ background: 'rgba(10,10,10,0.72)', backdropFilter: 'blur(10px)' }}
                    >
                        <div
                            className="w-full sm:max-w-[430px] bg-white rounded-t-[32px] sm:rounded-[28px] overflow-hidden shadow-[0_32px_80px_rgba(0,0,0,0.38)] flex flex-col"
                            style={{ animation: 'slideUpCard 0.38s cubic-bezier(0.34,1.26,0.64,1) both' }}
                        >
                            {/* Gradient header */}
                            <div className={`relative bg-gradient-to-br ${c.grad} px-6 pt-8 pb-12 text-white overflow-hidden`}>
                                <div className="absolute -top-10 -right-10 w-44 h-44 rounded-full bg-white/10" />
                                <div className="absolute -bottom-6 -left-8 w-32 h-32 rounded-full bg-white/10" />
                                <div className="absolute top-4 right-16 w-10 h-10 rounded-full bg-white/15" />
                                {/* Close button */}
                                <button
                                    onClick={closeCard}
                                    className="absolute top-4 right-4 w-8 h-8 rounded-full bg-white/20 hover:bg-white/30 flex items-center justify-center transition-colors"
                                >
                                    <MdClose className="text-[18px]" />
                                </button>
                                {/* Icon */}
                                <div className="flex justify-center mb-5">
                                    <div className="w-20 h-20 rounded-full bg-white/20 flex items-center justify-center">
                                        <div className="w-14 h-14 rounded-full bg-white/30 flex items-center justify-center">
                                            <IconComp className="text-[36px] text-white" />
                                        </div>
                                    </div>
                                </div>
                                <h2 className="font-black text-[20px] text-center leading-tight">{notifCard.title}</h2>
                            </div>

                            {/* Body */}
                            <div className="px-6 pt-5 pb-2">
                                <p className="text-[14px] text-slate-600 font-medium text-center leading-relaxed">
                                    {notifCard.message}
                                </p>
                                {notifCard.redirectTo && (
                                    <p className="text-[11px] text-slate-400 font-bold text-center mt-3 uppercase tracking-widest">
                                        Redirecting automatically...
                                    </p>
                                )}
                            </div>

                            {/* Actions */}
                            <div className="p-6 space-y-3">
                                {notifCard.onAction && notifCard.actionLabel && (
                                    <button
                                        onClick={() => { closeCard(); notifCard.onAction?.(); }}
                                        className={`w-full py-4 bg-gradient-to-r ${c.btnGrad} text-white rounded-2xl font-black text-[14px] flex items-center justify-center gap-2 shadow-lg ${c.btnShadow} transition-all active:scale-[0.98]`}
                                    >
                                        {notifCard.actionLabel}
                                        <MdArrowForward className="text-[18px]" />
                                    </button>
                                )}
                                <button
                                    onClick={closeCard}
                                    className="w-full py-3.5 border-2 border-slate-200 hover:border-slate-300 text-slate-600 rounded-2xl font-bold text-[13px] flex items-center justify-center gap-2 transition-all"
                                >
                                    <MdClose className="text-[18px]" />
                                    Band Karein
                                </button>
                            </div>
                        </div>
                    </div>
                );
            })()}

            {/* ── Out-of-Zone Restriction Overlay Card ─────────────────────── */}
            {showOutOfZoneOverlay && (
                <div
                    className="fixed inset-0 z-[150] flex items-end sm:items-center justify-center"
                    style={{ background: 'rgba(15,15,15,0.75)', backdropFilter: 'blur(8px)' }}
                >
                    <div
                        className="w-full sm:max-w-[420px] bg-white rounded-t-[32px] sm:rounded-[28px] overflow-hidden shadow-[0_30px_80px_rgba(0,0,0,0.35)] flex flex-col"
                        style={{ animation: 'slideUpCard 0.4s cubic-bezier(0.34,1.26,0.64,1) both' }}
                    >
                        {/* Decorative gradient header */}
                        <div className="relative bg-gradient-to-br from-rose-500 via-rose-600 to-orange-600 px-6 pt-8 pb-10 text-white overflow-hidden">
                            <div className="absolute -top-8 -right-8 w-40 h-40 rounded-full bg-white/10" />
                            <div className="absolute -bottom-4 -left-6 w-28 h-28 rounded-full bg-white/10" />
                            <div className="absolute top-6 right-14 w-12 h-12 rounded-full bg-white/15" />
                            <div className="relative flex justify-center mb-5">
                                <div className="relative">
                                    <div className="w-20 h-20 rounded-full bg-white/20 flex items-center justify-center">
                                        <div className="w-14 h-14 rounded-full bg-white/30 flex items-center justify-center">
                                            <MdLocationOff className="text-[36px] text-white" />
                                        </div>
                                    </div>
                                    <span className="absolute -bottom-1 -right-1 w-7 h-7 rounded-full bg-white flex items-center justify-center">
                                        <MdBlock className="text-[18px] text-rose-600" />
                                    </span>
                                </div>
                            </div>
                            <h2 className="font-black text-[22px] text-center leading-tight">
                                {checkoutReason === "outside_radius"
                                    ? "डिलीवरी रेडियस से बाहर"
                                    : checkoutReason === "restaurant_location_unverified"
                                        ? "लोकेशन अनवेरिफाइड"
                                        : checkoutReason === "invalid_location"
                                            ? "अमान्य लोकेशन"
                                            : "डिलीवरी उपलब्ध नहीं है"}
                            </h2>
                            <p className="text-[13px] text-white/80 text-center mt-1 font-medium">
                                {checkoutReason === "outside_radius"
                                    ? "Outside Maximum Delivery Radius"
                                    : checkoutReason === "restaurant_location_unverified"
                                        ? "Restaurant Location Unverified"
                                        : checkoutReason === "invalid_location"
                                            ? "Invalid Delivery Coordinates"
                                            : "Delivery Not Available in this Area"}
                            </p>
                        </div>
                        <div className="px-6 pt-5 pb-2">
                            <p className="text-[14px] text-slate-700 font-semibold text-center leading-relaxed">
                                {checkoutError || (
                                    <>Maaf karein, aapki current location hamare <span className="text-rose-600 font-black">active delivery area se bahar hai</span>. Hum filhal in chune hue areas mein deliver karte hain:</>
                                )}
                            </p>
                            {activeZones.length > 0 && (
                                <div className="mt-4">
                                    <p className="text-[11px] font-black text-slate-400 uppercase tracking-widest mb-2.5 text-center">✅ Hum in areas mein deliver karte hain</p>
                                    <div className="flex flex-wrap gap-2 justify-center">
                                        {activeZones.map((zone, i) => (
                                            <span key={i} className="px-3 py-1.5 bg-emerald-50 border border-emerald-200 text-emerald-700 text-[12px] font-bold rounded-full">
                                                📍 {zone}
                                            </span>
                                        ))}
                                    </div>
                                </div>
                            )}
                            <div className="mt-4 bg-amber-50 border border-amber-200 rounded-2xl p-3.5 flex items-start gap-3">
                                <MdTipsAndUpdates className="text-amber-600 text-[20px] shrink-0" />
                                <p className="text-[12px] text-amber-800 font-semibold leading-relaxed">
                                    Order place karne ke liye kripya aisa delivery address chunein jo hamare service area ke andar ho.
                                </p>
                            </div>
                        </div>
                        <div className="p-6 space-y-3">
                            <button
                                onClick={() => { setShowOutOfZoneOverlay(false); handleOpenAddressEditModal(); }}
                                className="w-full py-4 bg-gradient-to-r from-[#FF5C00] to-[#e05200] hover:from-[#e05200] hover:to-[#c84900] text-white rounded-2xl font-black text-[14px] flex items-center justify-center gap-2.5 shadow-lg shadow-orange-200 transition-all active:scale-[0.98]"
                            >
                                <MdEditLocation className="text-[20px]" />
                                Address Badlein / Change Delivery Address
                            </button>
                            <button
                                onClick={() => setShowOutOfZoneOverlay(false)}
                                className="w-full py-3.5 border-2 border-slate-200 hover:border-slate-300 text-slate-600 rounded-2xl font-bold text-[13px] flex items-center justify-center gap-2 transition-all"
                            >
                                <MdArrowBack className="text-[18px]" />
                                Wapas Jayein / Go Back
                            </button>
                        </div>
                    </div>
                </div>
            )}

            <style>{`
                @keyframes slideUpCard {
                    from { opacity: 0; transform: translateY(70px); }
                    to   { opacity: 1; transform: translateY(0); }
                }
            `}</style>
            {/* Top AppBar */}
            <header className="bg-white sticky top-0 z-40 pt-4 pb-3 px-4 flex items-center justify-between border-b border-slate-100">
                <button onClick={() => router.back()} className="w-8 h-8 flex items-center justify-center transition-transform active:scale-95 -ml-1">
                    <MdArrowBack className="text-[#a73a00] text-xl" />
                </button>
                <h1 className="font-bold text-[17px] text-slate-900 tracking-tight">Checkout</h1>
                <span className="font-bold text-[17px] text-[#a73a00]">ZipRocket</span>
            </header>

            <main className="px-4 py-5 space-y-5">
                {/* Delivery Address */}
                <div
                    onClick={handleOpenAddressEditModal}
                    className="bg-white rounded-xl p-4 shadow-sm border border-slate-100 flex items-center justify-between gap-3 cursor-pointer hover:border-slate-200 transition-colors"
                >
                    <div className="flex items-start gap-3">
                        <div className="w-10 h-10 rounded-lg bg-[#fff0e6] flex items-center justify-center text-[#a73a00] shrink-0 mt-0.5">
                            <MdHome className="text-xl" />
                        </div>
                        <div>
                            <h2 className="font-medium text-[15px] text-slate-900 leading-tight">Delivery ki Jankari</h2>
                            <p className="text-[12px] text-slate-700 mt-1 leading-relaxed font-bold">
                                {hasValidLocation && targetAddress
                                    ? targetAddress
                                    : "Select your delivery location"}
                            </p>
                            <p className="text-[10px] text-slate-450 font-extrabold mt-1 uppercase tracking-wider">
                                Phone: +91 {customPhone || user?.phone || "Uplabdh nahi"}
                            </p>
                        </div>
                    </div>
                    <div className="flex items-center gap-1 text-[#FF5C00] font-bold text-xs shrink-0">
                        <span>{hasValidLocation ? "Change" : "Select"}</span>
                        <MdEdit className="text-sm" />
                    </div>
                </div>

                {!hasValidLocation && (
                    <div
                        onClick={handleOpenAddressEditModal}
                        className="bg-orange-50 border border-orange-200 rounded-xl p-3.5 flex items-center justify-between gap-3 cursor-pointer hover:bg-orange-100/60 transition-colors"
                    >
                        <div className="flex items-center gap-3">
                            <div className="w-8 h-8 rounded-full bg-orange-100 flex items-center justify-center text-[#FF5C00] shrink-0">
                                <MdLocationOn className="text-[20px]" />
                            </div>
                            <div>
                                <h3 className="font-bold text-slate-900 text-[14px]">Select your delivery location</h3>
                                <p className="text-[12px] text-slate-600 mt-0.5 font-medium">
                                    Pata chunein taaki delivery fee aur delivery time calculate ho sake.
                                </p>
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={(e) => {
                                e.stopPropagation();
                                handleOpenAddressEditModal();
                            }}
                            className="px-3.5 py-1.5 bg-[#FF5C00] hover:bg-[#e05200] text-white text-xs font-bold rounded-lg shrink-0 shadow-sm transition-colors"
                        >
                            Select
                        </button>
                    </div>
                )}

                {/* Feasibility Warn Banners */}
                {checkoutError && (
                    <div className="bg-rose-50 border border-rose-100 rounded-xl p-3.5 flex items-start gap-3">
                        <div className="w-8 h-8 rounded-full bg-rose-100 flex items-center justify-center text-rose-700 shrink-0 mt-0.5">
                            <MdWarning className="text-[16px]" />
                        </div>
                        <div>
                            <h3 className="font-bold text-rose-850 text-[14px]">
                                {checkoutReason === "outside_radius"
                                    ? "Outside Delivery Radius"
                                    : checkoutReason === "outside_zone"
                                        ? "Outside Delivery Zone"
                                        : checkoutReason === "invalid_location"
                                            ? "Invalid Delivery Location"
                                            : checkoutReason === "restaurant_location_unverified"
                                                ? "Restaurant Location Unverified"
                                                : "Delivery Seema se Bahar"}
                            </h3>
                            <p className="text-[12px] text-rose-600 mt-0.5 leading-relaxed font-semibold">
                                {checkoutError}
                            </p>
                        </div>
                    </div>
                )}

                {/* Platform/Restaurant/Grocery Closed Warning Banner */}
                {isCheckoutDisabled && checkoutDisabledMessage && (
                    <div className="bg-rose-50 border border-rose-100 rounded-xl p-3.5 flex items-start gap-3">
                        <div className="w-8 h-8 rounded-full bg-rose-100 flex items-center justify-center text-rose-700 shrink-0 mt-0.5">
                            <MdError className="text-[16px]" />
                        </div>
                        <div>
                            <h3 className="font-bold text-rose-850 text-[14px]">Order Abhi Uplabdh Nahi Hai</h3>
                            <p className="text-[12px] text-rose-600 mt-0.5 leading-relaxed font-semibold">
                                {checkoutDisabledMessage}
                            </p>
                        </div>
                    </div>
                )}

                {/* Route-Based Distance & ETA */}
                {!loadingBill && billDetails && billDetails.isDeliverable === true && serverDistanceKm !== null && !checkoutError && (
                    <div className="bg-white rounded-xl p-4 shadow-sm border border-slate-100 flex justify-between items-center gap-3">
                        <div className="flex items-center gap-3">
                            <div className="w-10 h-10 rounded-lg bg-emerald-50 flex items-center justify-center text-emerald-600 shrink-0">
                                <MdSchedule className="text-xl" />
                            </div>
                            <div>
                                <h3 className="font-bold text-[14px] text-slate-800 leading-tight">Delivery ka Samay</h3>
                                <p className="text-[12px] text-slate-500 mt-1 leading-none font-medium">Fulfillment Distance: {serverDistanceKm} km</p>
                            </div>
                        </div>
                        <div className="text-right shrink-0">
                            <span className="font-extrabold text-slate-900 text-base block">{serverDurationMinutes || 25} min me</span>
                            <span className="text-[9px] text-emerald-650 font-bold uppercase tracking-wider leading-none block mt-1">Sabse tez delivery</span>
                        </div>
                    </div>
                )}

                {/* Offer / Zone Banner */}
                {loadingBill ? (
                    <div className="h-16 bg-slate-50 rounded-xl animate-pulse flex items-center justify-center text-slate-400 text-xs font-medium">
                        Calculating...
                    </div>
                ): isStandardFree && farAwayFee === 0 && !checkoutError && billDetails?.isDeliverable === true ? (
                <div className="bg-emerald-50 rounded-xl p-3.5 border border-emerald-100 flex items-start gap-3">
                    <div className="w-8 h-8 rounded-full bg-emerald-100 flex items-center justify-center text-emerald-700 shrink-0 mt-0.5">
                        <MdCelebration className="text-[16px]" />
                    </div>
                    <div>
                        <h3 className="font-semibold text-emerald-850 text-[14px]">Mubarak ho! FREE delivery lag gayi! 🎉</h3>
                        <p className="text-[12px] text-emerald-600 mt-0.5 font-medium">Aapke order par delivery charge bilkul FREE hai.</p>
                    </div>
                </div>
                ) : isStandardFree && farAwayFee > 0 && !checkoutError && billDetails?.isDeliverable === true ? (
                <div className="bg-emerald-50 rounded-xl p-3.5 border border-emerald-100 flex items-start gap-3">
                    <div className="w-8 h-8 rounded-full bg-emerald-100 flex items-center justify-center text-emerald-700 shrink-0 mt-0.5">
                        <MdCelebration className="text-[16px]" />
                    </div>
                    <div>
                        <h3 className="font-semibold text-emerald-850 text-[14px]">Delivery charge FREE hai!</h3>
                        <p className="text-[12px] text-emerald-700 mt-0.5 font-medium">
                            Sirf far-away delivery charge ₹{farAwayFee} lagega (aapka address {serverDistanceKm ?? 0} km door hai).
                        </p>
                    </div>
                </div>
                ) : !checkoutError && billDetails?.isDeliverable === true && serverDistanceKm !== null ? (
                <div className="bg-[#fff5f0] rounded-xl p-3.5 border border-[#fdeadd] flex items-start gap-3">
                    <div className="w-8 h-8 rounded-full bg-[#fdeadd] flex items-center justify-center text-[#a73a00] shrink-0 mt-0.5">
                        <MdLocalShipping className="text-[16px]" />
                    </div>
                    <div className="flex-1">
                        <h3 className="font-bold text-[#a73a00] text-[14px]">Surakshit & Superfast Delivery</h3>
                        <p className="text-[12px] text-slate-600 mt-0.5 leading-relaxed font-semibold">
                            {serverDistanceKm} km doori se seedha aapke ghar tak ({billDetails?.zoneName || "ZipRocket Zone"}).
                        </p>
                    </div>
                </div>
                ) : null}

                {/* Order Summary */}
                <section>
                    <h2 className="text-[14px] text-slate-600 mb-3 px-1">Order Items (Samaan)</h2>
                    <div className="bg-white rounded-xl shadow-sm border border-slate-100 overflow-hidden divide-y divide-slate-100">
                        {isMixedOrder ? (
                            <>
                                <div className="p-3 bg-slate-50/70 flex items-center justify-between text-xs font-bold text-slate-700">
                                    <span>Food from {cart.vendorName || "Restaurant"}</span>
                                    <span>{cart.items.length} {cart.items.length === 1 ? 'item' : 'items'}</span>
                                </div>
                                {cart.items.map((item) => (
                                    <div key={item.id} className="p-3.5 flex items-center justify-between">
                                        <div className="flex items-center gap-3">
                                            {item.img ? (
                                                <div className="w-14 h-14 rounded-lg overflow-hidden bg-slate-50 shrink-0 border border-slate-100 relative">
                                                    <OptimizedImage
                                                        src={item.img}
                                                        alt={item.name}
                                                        className="w-full h-full object-cover mix-blend-multiply"
                                                        preset="thumbnail"
                                                    />
                                                </div>
                                            ) : (
                                                <div className="w-14 h-14 rounded-lg overflow-hidden bg-slate-50 flex items-center justify-center shrink-0 border border-slate-100">
                                                    <MdFastfood className="text-slate-350 text-xl" />
                                                </div>
                                            )}
                                            <div>
                                                <h3 className="font-medium text-[14px] text-slate-900 line-clamp-1">{item.name}</h3>
                                                <p className="text-[12px] text-slate-500 mt-0.5">Qty: {item.quantity}</p>
                                            </div>
                                        </div>
                                        <span className="font-medium text-[14px] text-slate-900">₹{(Number(item?.price) || 0) * (Number(item?.quantity) || 1)}</span>
                                    </div>
                                ))}

                                <div className="p-3 bg-slate-50/70 flex items-center justify-between text-xs font-bold text-slate-700 border-t border-slate-100">
                                    <span>Groceries</span>
                                    <span>{(cart.groceryItems || []).length} {(cart.groceryItems || []).length === 1 ? 'item' : 'items'}</span>
                                </div>
                                {(cart.groceryItems || []).map((item) => (
                                    <div key={item.id} className="p-3.5 flex items-center justify-between">
                                        <div className="flex items-center gap-3">
                                            {item.img ? (
                                                <div className="w-14 h-14 rounded-lg overflow-hidden bg-slate-50 shrink-0 border border-slate-100 relative">
                                                    <OptimizedImage
                                                        src={item.img}
                                                        alt={item.name}
                                                        className="w-full h-full object-cover mix-blend-multiply"
                                                        preset="thumbnail"
                                                    />
                                                </div>
                                            ) : (
                                                <div className="w-14 h-14 rounded-lg overflow-hidden bg-slate-50 flex items-center justify-center shrink-0 border border-slate-100">
                                                    <MdShoppingBag className="text-slate-350 text-xl" />
                                                </div>
                                            )}
                                            <div>
                                                <h3 className="font-medium text-[14px] text-slate-900 line-clamp-1">{item.name}</h3>
                                                <p className="text-[12px] text-slate-500 mt-0.5">Qty: {item.quantity}</p>
                                            </div>
                                        </div>
                                        <span className="font-medium text-[14px] text-slate-900">₹{(Number(item?.price) || 0) * (Number(item?.quantity) || 1)}</span>
                                    </div>
                                ))}
                            </>
                        ) : (
                            cart.items.map((item, index) => (
                                <div key={item.id} className={`p-3.5 flex items-center justify-between ${index < cart.items.length - 1 ? 'border-b border-slate-100' : ''}`}>
                                    <div className="flex items-center gap-3">
                                        {item.img ? (
                                            <div className="w-14 h-14 rounded-lg overflow-hidden bg-slate-50 shrink-0 border border-slate-100 relative">
                                                <OptimizedImage
                                                    src={item.img}
                                                    alt={item.name}
                                                    className="w-full h-full object-cover mix-blend-multiply"
                                                    preset="thumbnail"
                                                />
                                            </div>
                                        ) : (
                                            <div className="w-14 h-14 rounded-lg overflow-hidden bg-slate-50 flex items-center justify-center shrink-0 border border-slate-100">
                                                {cart.orderType === 'grocery' ? (
                                                    <MdShoppingBag className="text-slate-350 text-xl" />
                                                ) : (
                                                    <MdFastfood className="text-slate-350 text-xl" />
                                                )}
                                            </div>
                                        )}
                                        <div>
                                            <h3 className="font-medium text-[14px] text-slate-900 line-clamp-1">{item.name}</h3>
                                            <p className="text-[12px] text-slate-500 mt-0.5">Qty: {item.quantity}</p>
                                        </div>
                                    </div>
                                    <span className="font-medium text-[14px] text-slate-900">₹{(Number(item?.price) || 0) * (Number(item?.quantity) || 1)}</span>
                                </div>
                            ))
                        )}
                    </div>
                </section>

                {/* Coupons & Loyalty System */}
                <section className="space-y-3">
                    <h2 className="text-[14px] text-slate-600 px-1">Offers & Benefits</h2>

                    {appliedCouponCode ? (
                        <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 flex items-center justify-between shadow-sm animate-fadeIn">
                            <div className="flex items-center gap-3">
                                <div className="w-10 h-10 rounded-lg bg-emerald-100 text-emerald-700 flex items-center justify-center">
                                    <MdSell className="text-[20px]" />
                                </div>
                                <div>
                                    <div className="flex items-center gap-2">
                                        <span className="px-2 py-0.5 bg-emerald-600 text-white font-extrabold text-[11px] rounded tracking-wider uppercase">{appliedCouponCode}</span>
                                        <span className="text-[11px] text-emerald-700 font-bold">Applied!</span>
                                    </div>
                                    <p className="text-[13px] text-slate-700 font-bold mt-1">Is order par ₹{billDetails?.discountAmount || 0} bachaye!</p>
                                </div>
                            </div>
                            <button
                                onClick={handleRemoveCoupon}
                                className="text-xs text-rose-600 font-extrabold hover:text-rose-700 uppercase tracking-wider transition-all px-3 py-1.5 hover:bg-rose-50 rounded-lg"
                            >
                                Remove
                            </button>
                        </div>
                    ) : availableCoupons.length > 0 ? (
                        <div className="bg-[#fff9e6] border border-[#ffe0b3] rounded-xl p-4 flex items-center justify-between shadow-sm animate-fadeIn">
                            <div className="flex items-center gap-3">
                                <div className="w-10 h-10 rounded-lg bg-[#fff0e6] text-[#a73a00] flex items-center justify-center">
                                    <MdCelebration className="text-[20px]" />
                                </div>
                                <div>
                                    <div className="flex items-center gap-2">
                                        <span className="px-2 py-0.5 border border-dashed border-[#a73a00] text-[#a73a00] font-black text-xs rounded uppercase tracking-widest">{availableCoupons[0].code}</span>
                                        <span className="text-[11px] text-emerald-700 font-extrabold">Save ₹{availableCoupons[0].estimatedDiscount}!</span>
                                    </div>
                                    <p className="text-[12px] text-slate-600 mt-1 font-semibold line-clamp-1">{availableCoupons[0].description}</p>
                                </div>
                            </div>
                            <button
                                onClick={() => handleApplyCoupon(availableCoupons[0].code)}
                                disabled={applyingCoupon}
                                className="px-4 py-2 bg-gradient-to-r from-[#FF5C00] to-[#e05200] text-white text-[11px] font-black uppercase tracking-wider rounded-xl shadow-sm transition-all hover:scale-[1.02] active:scale-[0.98]"
                            >
                                Apply
                            </button>
                        </div>
                    ) : null}

                    <div
                        onClick={() => setIsCouponDrawerOpen(true)}
                        className="bg-white rounded-xl p-4 shadow-sm border border-slate-100 flex items-center justify-between gap-3 cursor-pointer hover:border-slate-200 transition-colors"
                    >
                        <div className="flex items-start gap-3">
                            <div className="w-10 h-10 rounded-lg bg-orange-50 flex items-center justify-center text-[#FF5C00] shrink-0 mt-0.5">
                                <MdSell className="text-[20px]" />
                            </div>
                            <div>
                                <h3 className="font-bold text-[14px] text-slate-800 leading-tight">Coupons & Promo Offers</h3>
                                <p className="text-[12px] text-slate-500 mt-1 font-medium">
                                    {availableCoupons.length > 0
                                        ? `Aapke liye ${availableCoupons.length} coupons uplabdh hain bachat karne ke liye`
                                        : "Sabhi offers aur discount yahan dekhein"}
                                </p>
                            </div>
                        </div>
                        <MdChevronRight className="text-slate-400 text-sm shrink-0" />
                    </div>
                </section>

                {/* Payment Method Selectors */}
                <section>
                    <h2 className="text-[14px] text-slate-600 mb-3 px-1">Payment ka Tarika Chunein</h2>
                    <div className="space-y-3">
                        {/* CASH ON DELIVERY (COD) */}
                        <div
                            onClick={() => !checkoutError && !isCheckoutDisabled && setPaymentMethod('COD')}
                            className={`bg-white rounded-xl p-3.5 shadow-sm border transition-all flex items-center justify-between cursor-pointer ${(checkoutError || isCheckoutDisabled) ? 'opacity-50 cursor-not-allowed' : ''
                                } ${paymentMethod === 'COD' && !checkoutError && !isCheckoutDisabled ? 'border-[#FF5C00] ring-1 ring-[#FF5C00]/20' : 'border-slate-100 hover:border-slate-200'}`}
                        >
                            <div className="flex items-center gap-3">
                                <div className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${paymentMethod === 'COD' && !checkoutError && !isCheckoutDisabled ? 'bg-[#FF5C00]/10 text-[#FF5C00]' : 'bg-slate-100 text-slate-500'}`}>
                                    <MdPayments className="text-[20px]" />
                                </div>
                                <div>
                                    <h3 className="font-bold text-[14px] text-slate-900 leading-tight">Ghar Pahunche Tab Pay Karein (Cash on Delivery)</h3>
                                    <p className="text-[11px] text-slate-500 mt-0.5 pr-4">Order milne par cash dein ya delivery wale ko QR scan karke pay karein</p>
                                </div>
                            </div>
                            <div className={`w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 ${paymentMethod === 'COD' && !checkoutError && !isCheckoutDisabled ? 'border-[#FF5C00]' : 'border-slate-355'}`}>
                                {paymentMethod === 'COD' && !checkoutError && !isCheckoutDisabled && <div className="w-2.5 h-2.5 rounded-full bg-[#FF5C00]"></div>}
                            </div>
                        </div>

                        {/* ONLINE */}
                        <div
                            onClick={() => !checkoutError && !isCheckoutDisabled && setPaymentMethod('ONLINE')}
                            className={`bg-white rounded-xl p-3.5 shadow-sm border transition-all flex items-center justify-between cursor-pointer ${(checkoutError || isCheckoutDisabled) ? 'opacity-50 cursor-not-allowed' : ''
                                } ${paymentMethod === 'ONLINE' && !checkoutError && !isCheckoutDisabled ? 'border-[#FF5C00] ring-1 ring-[#FF5C00]/20' : 'border-slate-100 hover:border-slate-200'}`}
                        >
                            <div className="flex items-center gap-3">
                                <div className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${paymentMethod === 'ONLINE' && !checkoutError && !isCheckoutDisabled ? 'bg-[#FF5C00]/10 text-[#FF5C00]' : 'bg-slate-100 text-slate-500'}`}>
                                    <MdAccountBalanceWallet className="text-[20px]" />
                                </div>
                                <div>
                                    <h3 className="font-bold text-[14px] text-slate-900 leading-tight">Online Payment (UPI / QR)</h3>
                                    <p className="text-[11px] text-slate-500 mt-0.5 pr-4">Google Pay, PhonePe, Paytm, Amazon Pay, se turant pay karein</p>
                                </div>
                            </div>
                            <div className={`w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 ${paymentMethod === 'ONLINE' && !checkoutError && !isCheckoutDisabled ? 'border-[#FF5C00]' : 'border-slate-355'}`}>
                                {paymentMethod === 'ONLINE' && !checkoutError && !isCheckoutDisabled && <div className="w-2.5 h-2.5 rounded-full bg-[#FF5C00]"></div>}
                            </div>
                        </div>
                    </div>
                </section>

                {/* Bill Details */}
                <section className="bg-white rounded-xl p-4 shadow-sm border border-slate-100">
                    <h2 className="font-medium text-[15px] text-slate-900 mb-4">Bill Details</h2>
                    {!hasValidLocation ? (
                        <div className="text-center py-6 px-4">
                            <p className="text-slate-600 text-sm font-semibold mb-3">
                                Select your delivery location to view bill details and delivery fees.
                            </p>
                            <button
                                type="button"
                                onClick={handleOpenAddressEditModal}
                                className="px-4 py-2 bg-[#FF5C00] hover:bg-[#e05200] text-white text-xs font-bold rounded-xl transition-all shadow-sm"
                            >
                                Select Delivery Location
                            </button>
                        </div>
                    ) : loadingBill ? (
                        <div className="space-y-3.5 py-2">
                            <div className="flex items-center justify-between text-slate-500 text-sm font-medium">
                                <span>Calculating bill...</span>
                                <span className="text-xs text-[#FF5C00] font-bold animate-pulse">Calculating...</span>
                            </div>
                            <div className="h-4 bg-slate-50 rounded animate-pulse" />
                            <div className="h-4 bg-slate-50 rounded animate-pulse w-5/6" />
                            <div className="h-4 bg-slate-50 rounded animate-pulse w-3/4" />
                            <div className="h-6 bg-slate-100 rounded animate-pulse pt-2" />
                        </div>
                    ) : checkoutError ? (
                        <div className="text-center py-6 px-4 text-rose-600 text-xs font-semibold">
                            {checkoutError}
                        </div>
                    ) : billDetails && billDetails.isDeliverable === true ? (
                        <>
                            {isEligibleForFreeDeliveryNudge && (
                                <div className="flex items-center gap-2.5 bg-emerald-50 border border-emerald-200 rounded-2xl p-3.5 mb-3">
                                    <MdLocalShipping className="text-emerald-600 text-xl shrink-0" />
                                    <p className="text-[12px] font-bold text-emerald-800">
                                        {farAwayFee > 0 ? (
                                            <>
                                                ₹{amountNeededForFreeDelivery.toFixed(0)} aur add karo, delivery charge FREE (far-away charge alag se lagega) 🚚
                                                <span className="block text-[10px] font-medium text-emerald-700 mt-0.5">
                                                    Bas ₹{amountNeededForFreeDelivery.toFixed(0)} ka samaan aur jodein aur FREE standard delivery paayein (far-away charge alag se lagega)
                                                </span>
                                            </>
                                        ) : (
                                            <>
                                                ₹{amountNeededForFreeDelivery.toFixed(0)} aur add karo, FREE delivery pao! 🚚
                                                <span className="block text-[10px] font-medium text-emerald-600 mt-0.5">
                                                    Bas ₹{amountNeededForFreeDelivery.toFixed(0)} ka samaan aur jodein aur FREE delivery paayein
                                                </span>
                                            </>
                                        )}
                                    </p>
                                </div>
                            )}

                            {isMixedOrder ? (
                                <>
                                    {foodShortfall > 0 && (
                                        <div className="flex items-center gap-2.5 bg-amber-50 border border-amber-200 rounded-2xl p-3.5 mb-3">
                                            <MdWarning className="text-amber-600 text-xl shrink-0" />
                                            <p className="text-[12px] font-bold text-amber-900">
                                                Add Rs {foodShortfall.toFixed(0)} more from {cart.vendorName || "restaurant"} to order together
                                            </p>
                                        </div>
                                    )}
                                    {grocerShortfall > 0 && (
                                        <div className="flex items-center gap-2.5 bg-amber-50 border border-amber-200 rounded-2xl p-3.5 mb-3">
                                            <MdWarning className="text-amber-600 text-xl shrink-0" />
                                            <p className="text-[12px] font-bold text-amber-900">
                                                Add Rs {grocerShortfall.toFixed(0)} more groceries (minimum Rs {billDetails?.minOrderValueGrocery || 0})
                                            </p>
                                        </div>
                                    )}
                                </>
                            ) : (
                                isBelowMinimum && activeMinOrderValue > 0 && (
                                    <div className="flex items-center gap-2.5 bg-amber-50 border border-amber-200 rounded-2xl p-3.5 mb-3">
                                        <MdWarning className="text-amber-600 text-xl shrink-0" />
                                        <p className="text-[12px] font-bold text-amber-900">
                                            Minimum order ke liye ₹{amountNeededForMinOrder.toFixed(0)} aur jodein (Kam se kam ₹{activeMinOrderValue} ka order hona zaroori hai)
                                            <span className="block text-[10px] font-medium text-amber-700 mt-0.5">
                                                {cart.orderType === 'food' ? 'Food' : 'Grocery'} ke liye minimum order ₹{activeMinOrderValue} hai
                                            </span>
                                        </p>
                                    </div>
                                )
                            )}

                            <div className="space-y-2.5 text-[13px]">
                                <div className="flex justify-between text-slate-600">
                                    <span>Item total</span>
                                    <span className="text-slate-900 font-medium">₹{(Number(billDetails.itemTotal ?? itemTotal) || 0).toFixed(2)}</span>
                                </div>

                                        <div className="flex justify-between items-center text-slate-600">
                                            <button
                                                ref={deliveryBreakdownTriggerRef}
                                                type="button"
                                                onClick={() => setShowDeliveryBreakdown(true)}
                                                aria-haspopup="dialog"
                                                aria-expanded={showDeliveryBreakdown}
                                                aria-label="Delivery Charge, view fee breakdown"
                                                className="underline decoration-dotted underline-offset-4 decoration-slate-400 hover:text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#FF5C00]/30 rounded px-0.5 -mx-0.5 text-left"
                                            >
                                                Delivery partner fee
                                            </button>
                                            <span className="text-slate-900 font-medium flex items-center gap-1.5">
                                                {serverDeliveryFee !== null ? (
                                                    <>
                                                {deliveryDiscount > 0 && (
                                                    <span className="text-slate-400 line-through font-normal">
                                                        ₹{deliveryTotalBeforeDiscount.toFixed(2)}
                                                    </span>
                                                )}
                                                {serverDeliveryFee === 0 ? (
                                                    <span className="text-emerald-600 font-bold uppercase">FREE</span>
                                                ) : (
                                                    <span>₹{serverDeliveryFee.toFixed(2)}</span>
                                                )}
                                            </>
                                            ) : (
                                            <span className="text-slate-400">Calculating...</span>
                                        )}
                                    </span>
                                </div>

                                {Number(billDetails.smallOrderFee) > 0 && (
                                    <div className="flex justify-between text-[#FF5C00]">
                                        <span>Small Order Handling Fee</span>
                                        <span className="font-medium">₹{(Number(billDetails.smallOrderFee) || 0).toFixed(2)}</span>
                                    </div>
                                )}

                                {Number(billDetails.platformFee) > 0 && (
                                    <div className="flex justify-between text-slate-600">
                                        <span>Platform Fee</span>
                                        <span className="text-slate-900 font-medium">₹{(Number(billDetails.platformFee) || 0).toFixed(2)}</span>
                                    </div>
                                )}

                                {Number(billDetails.packagingCharge) > 0 && (
                                    <div className="flex justify-between text-slate-600">
                                        <span>Packaging Charge</span>
                                        <span className="text-slate-900 font-medium">₹{(Number(billDetails.packagingCharge) || 0).toFixed(2)}</span>
                                    </div>
                                )}

                                {Number(billDetails.convenienceFee) > 0 && (
                                    <div className="flex justify-between text-slate-600">
                                        <span>Convenience Fee</span>
                                        <span className="text-slate-900 font-medium">₹{(Number(billDetails.convenienceFee) || 0).toFixed(2)}</span>
                                    </div>
                                )}

                                {Number(billDetails.multiVendorFee) > 0 && (
                                    <div className="flex justify-between text-slate-600">
                                        <span>Multi-vendor fee</span>
                                        <span className="text-slate-900 font-medium">₹{(Number(billDetails.multiVendorFee) || 0).toFixed(2)}</span>
                                    </div>
                                )}

                                {Number(billDetails.surgeCharge) > 0 && (
                                    <div className="flex justify-between text-[#c2410c] font-semibold animate-pulse">
                                        <span className="flex items-center gap-1">
                                            <MdThunderstorm className="text-[15px]" />
                                            Surge Surcharge (Maang / Mausam)
                                        </span>
                                        <span>₹{(Number(billDetails.surgeCharge) || 0).toFixed(2)}</span>
                                    </div>
                                )}

                                <div className="flex justify-between text-slate-600">
                                    <span>Govt Tax (GST)</span>
                                    <span className="text-slate-900 font-medium">
                                        {serverGST !== null ? `₹${serverGST.toFixed(2)}` : <span className="text-slate-400">Calculating...</span>}
                                    </span>
                                </div>

                                {billDetails.discountAmount !== undefined && Number(billDetails.discountAmount) > 0 && (
                                    <div className="flex justify-between text-emerald-600 font-extrabold animate-pulse bg-emerald-50/50 p-2.5 rounded-xl border border-dashed border-emerald-200">
                                        <span className="flex items-center gap-1.5">
                                            <MdSell className="text-[16px]" />
                                            Coupon Discount ({appliedCouponCode})
                                        </span>
                                        <span>-₹{(Number(billDetails.discountAmount) || 0).toFixed(2)}</span>
                                    </div>
                                )}

                                <div className="pt-3.5 mt-3.5 border-t border-slate-100 flex justify-between">
                                    <div>
                                        <span className="font-medium text-[15px] text-slate-900 block">Total To Pay</span>
                                        {billDetails.zoneName && (
                                            <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">
                                                Calculated at {billDetails.zoneName}
                                            </span>
                                        )}
                                    </div>
                                    <span className="font-medium text-[16px] text-[#FF5C00]">
                                        {serverGrandTotal !== null ? `₹${serverGrandTotal.toFixed(2)}` : <span className="text-slate-400 text-sm">Calculating...</span>}
                                    </span>
                                </div>
                            </div>
                        </>
                    ) : null}
                </section>

                {!loadingBill && !checkoutError && billDetails?.isDeliverable === true && farAwayFee > 0 && (
                    <div className="bg-amber-50 border border-amber-200/80 rounded-xl p-3 flex items-start gap-2.5">
                        <MdInfo className="text-amber-700 text-[16px] shrink-0 mt-0.5" />
                        <div className="text-[11px] text-amber-900 leading-relaxed space-y-1">
                            <p className="font-medium">
                                <span className="font-bold">Long distance delivery charge:</span> Aapka address {serverDistanceKm ?? 0} km door hai. {farAwayFromKm !== null ? `${farAwayFromKm} km se zyada door` : "Door"} ke orders par ₹{farAwayFee} ka long distance charge lagta hai. Yeh FREE delivery lagne ke baad bhi lagta hai.
                            </p>
                            {deliveryDiscount > 0 && (
                                <p className="font-semibold text-amber-800">
                                    FREE delivery ka fayda sirf base fee par milta hai.
                                </p>
                            )}
                        </div>
                    </div>
                )}
            </main>

            {showDeliveryBreakdown && billDetails?.isDeliverable === true && (
                <div
                    className="fixed inset-0 bg-black/50 backdrop-blur-[1px] z-[100] flex items-center justify-center p-4"
                    onClick={closeDeliveryBreakdown}
                >
                    <div
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="delivery-breakdown-title"
                        onClick={(e) => e.stopPropagation()}
                        className="bg-white rounded-2xl w-full max-w-sm shadow-2xl border border-slate-100 p-5 space-y-4 animate-in fade-in zoom-in-95 duration-150"
                    >
                        <h3 id="delivery-breakdown-title" className="text-[15px] font-bold text-slate-900">
                            Delivery Charge Breakdown
                        </h3>
                        <div className="divide-y divide-dashed divide-slate-200 text-[13px]">
                            <div className="py-2.5 flex justify-between items-center text-slate-700">
                                <span>Base fee</span>
                                <span className="font-medium text-slate-900">₹{baseDeliveryCharge.toFixed(2)}</span>
                            </div>
                            {farAwayFee > 0 && (
                                <div className="py-2.5 flex justify-between items-start gap-3 text-slate-700">
                                    <div>
                                        <span className="block">Long distance fee</span>
                                        {farAwayFromKm !== null && (
                                            <span className="text-[11px] text-slate-500 block">
                                                charged from {farAwayFromKm} km onwards
                                            </span>
                                        )}
                                    </div>
                                    <span className="font-medium text-slate-900 shrink-0">₹{farAwayFee.toFixed(2)}</span>
                                </div>
                            )}
                            {surgeChargeVal > 0 && (
                                <div className="py-2.5 flex justify-between items-center text-slate-700">
                                    <span>Surge surcharge</span>
                                    <span className="font-medium text-slate-900">₹{surgeChargeVal.toFixed(2)}</span>
                                </div>
                            )}
                            {deliveryDiscount > 0 && (
                                <div className="py-2.5 flex justify-between items-center text-emerald-700 font-semibold">
                                    <span>Free delivery discount</span>
                                    <span>-₹{deliveryDiscount.toFixed(2)}</span>
                                </div>
                            )}
                            <div className="pt-3 pb-1 flex justify-between items-center font-bold text-slate-900 text-[14px]">
                                <span>Delivery charge to pay</span>
                                <span className={serverDeliveryFee === 0 ? "text-emerald-600 uppercase" : ""}>
                                    {serverDeliveryFee === 0 ? "FREE" : `₹${(serverDeliveryFee ?? 0).toFixed(2)}`}
                                </span>
                            </div>
                        </div>
                        <button
                            ref={deliveryBreakdownOkayRef}
                            type="button"
                            onClick={closeDeliveryBreakdown}
                            className="w-full py-2.5 bg-[#FF5C00] hover:bg-[#e05200] text-white rounded-xl text-xs font-bold uppercase tracking-wider transition-colors focus:outline-none focus:ring-2 focus:ring-[#FF5C00]/40"
                        >
                            OKAY
                        </button>
                    </div>
                </div>
            )}

            {/* Bottom Fixed Action Bar */}
            <div className="fixed bottom-0 left-0 w-full bg-white border-t border-slate-100 p-4 pb-safe z-50">
                <button
                    onClick={handlePlaceOrder}
                    disabled={
                        placingOrder ||
                        loadingBill ||
                        !hasValidLocation ||
                        !billDetails ||
                        billDetails.isDeliverable !== true ||
                        !!checkoutError ||
                        isCheckoutDisabled ||
                        isBelowMinimum
                    }
                    className={`w-full bg-[#FF5C00] hover:bg-[#e05200] text-white rounded-xl py-3.5 flex items-center justify-center gap-2 transition-transform active:scale-[0.98] shadow-sm font-bold ${placingOrder ||
                            loadingBill ||
                            !hasValidLocation ||
                            !billDetails ||
                            billDetails.isDeliverable !== true ||
                            !!checkoutError ||
                            isCheckoutDisabled ||
                            isBelowMinimum
                            ? 'opacity-70 cursor-not-allowed bg-slate-350 hover:bg-slate-350'
                            : ''
                        }`}
                >
                    <span className="font-medium text-[15px]">
                        {isCheckoutDisabled
                            ? 'Order abhi band hai'
                            : !hasValidLocation
                                ? 'Select your delivery location'
                                : loadingBill
                                    ? 'Calculating...'
                                    : checkoutError
                                        ? (checkoutReason === 'outside_radius'
                                            ? 'Outside Delivery Radius'
                                            : checkoutReason === 'outside_zone'
                                                ? 'Outside Delivery Zone'
                                                : checkoutReason === 'invalid_location'
                                                    ? 'Invalid Delivery Location'
                                                    : checkoutReason === 'restaurant_location_unverified'
                                                        ? 'Restaurant Location Unverified'
                                                        : 'Delivery Seema se Bahar')
                                        : isBelowMinimum
                                            ? isMixedOrder
                                                ? (foodShortfall > 0 ? `Add Rs ${foodShortfall.toFixed(0)} more from restaurant` : `Add Rs ${grocerShortfall.toFixed(0)} more groceries`)
                                                : `Order ke liye ₹${amountNeededForMinOrder.toFixed(0)} aur jodein`
                                            : placingOrder
                                                ? 'Order confirm ho raha hai...'
                                                : (paymentMethod === 'ONLINE' ? 'Online Pay Karein & Order Place Karein' : 'Order Confirm Karein')}
                    </span>
                    {!placingOrder &&
                        !loadingBill &&
                        hasValidLocation &&
                        billDetails?.isDeliverable === true &&
                        !checkoutError &&
                        !isCheckoutDisabled &&
                        !isBelowMinimum && <MdArrowForward className="text-[20px]" />}
                </button>
                <p className="text-center text-[10px] text-slate-500 mt-2.5">
                    By placing this order, you agree to our Terms & Conditions
                </p>
            </div>

            {/* Premium Glassmorphic Address & Phone Edit Modal */}
            {isAddressEditModalOpen && (
                <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[100] flex items-center justify-center p-4">
                    <div className="bg-white rounded-[28px] w-[460px] max-w-[92vw] min-w-[320px] overflow-hidden shadow-[0_20px_50px_rgba(0,0,0,0.15)] border border-slate-100 flex flex-col shrink-0 animate-in fade-in zoom-in-95 duration-200">
                        {/* Modal Header */}
                        <div className="px-6 pt-6 pb-4 flex items-center justify-between border-b border-slate-50">
                            <div>
                                <h3 className="font-extrabold text-[18px] text-slate-900 tracking-tight">
                                    {checkoutAddressStep === 'select' ? 'Delivery ka Pata Chunein' : 'Pata ki Jankari'}
                                </h3>
                                <p className="text-[10px] text-[#FF5C00] font-black uppercase tracking-wider mt-0.5">ZipRocket Fast Delivery</p>
                            </div>
                            <button
                                onClick={() => setIsAddressEditModalOpen(false)}
                                className="w-8 h-8 rounded-full bg-slate-50 hover:bg-slate-100 flex items-center justify-center text-slate-450 transition-colors"
                            >
                                <MdClose className="text-[18px]" />
                            </button>
                        </div>

                        {/* Modal Content */}
                        {checkoutAddressStep === 'select' ? (
                            <div className="p-6 space-y-4 max-h-[60vh] overflow-y-auto">
                                <h4 className="text-[11px] font-black text-slate-400 uppercase tracking-wider mb-2">Select a Saved Address</h4>
                                {savedAddresses.length === 0 ? (
                                    <div className="bg-slate-50 rounded-2xl p-6 text-center text-xs text-slate-400 font-semibold border border-slate-100">
                                        No saved addresses found.
                                    </div>
                                ) : (
                                    <div className="space-y-3">
                                        {savedAddresses.map((addr) => {
                                            const isSelected = selectedAddressId === addr._id;
                                            let IconComp = MdHome;
                                            if (addr.label === 'Work') IconComp = MdWork;
                                            if (addr.label === 'Other') IconComp = MdHomeWork;

                                            return (
                                                <div
                                                    key={addr._id}
                                                    onClick={() => handleSelectSavedAddress(addr)}
                                                    className={`p-4 bg-white border rounded-2xl shadow-sm hover:shadow-md transition-all cursor-pointer flex justify-between items-start ${isSelected
                                                        ? 'border-[#FF5C00] ring-1 ring-[#FF5C00]/15'
                                                        : 'border-slate-100 hover:border-slate-200'
                                                        }`}
                                                >
                                                    <div className="flex gap-3">
                                                        <div className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${isSelected ? 'bg-[#FF5C00]/10 text-[#FF5C00]' : 'bg-slate-100 text-slate-550'
                                                            }`}>
                                                            <IconComp className="text-[18px]" />
                                                        </div>
                                                        <div>
                                                            <div className="flex items-center gap-2">
                                                                <span className="font-bold text-[14px] text-slate-800 leading-none">{addr.label}</span>
                                                                {addr.isDefault && (
                                                                    <span className="px-1.5 py-0.5 bg-emerald-50 text-emerald-700 text-[8px] font-black uppercase tracking-wider rounded">Default</span>
                                                                )}
                                                            </div>
                                                            <p className="text-[12px] text-slate-500 mt-1.5 leading-snug line-clamp-2 pr-4">{addr.fullAddress}</p>
                                                        </div>
                                                    </div>
                                                    <div className={`w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 ${isSelected ? 'border-[#FF5C00]' : 'border-slate-300'
                                                        }`}>
                                                        {isSelected && <div className="w-2.5 h-2.5 rounded-full bg-[#FF5C00]"></div>}
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}
                                <button
                                    type="button"
                                    onClick={() => setCheckoutAddressStep('form')}
                                    className="w-full mt-4 py-3.5 bg-[#FF5C00]/10 hover:bg-[#FF5C00]/15 text-[#FF5C00] rounded-2xl font-bold text-xs uppercase tracking-wider transition-all active:scale-[0.98] flex items-center justify-center gap-2"
                                >
                                    <MdAdd className="text-[18px]" />
                                    Add New Delivery Address
                                </button>
                            </div>
                        ) : (
                            <div className="p-6 space-y-4.5 max-h-[60vh] overflow-y-auto">
                                {editError && (
                                    <div className="bg-rose-50 border border-rose-100 rounded-xl p-3 flex gap-2.5 items-start text-rose-700">
                                        <MdError className="text-[18px] shrink-0 mt-0.5" />
                                        <p className="text-[12px] font-bold leading-relaxed">{editError}</p>
                                    </div>
                                )}

                                {/* Tag segmented control */}
                                <div className="bg-[#f0f0f4] rounded-full p-1 flex justify-between gap-1 w-full">
                                    {([
                                        { id: 'Home', label: 'House', iconComp: MdHome },
                                        { id: 'Work', label: 'Office', iconComp: MdWork },
                                        { id: 'Other', label: 'Other', iconComp: MdMyLocation }
                                    ] as const).map((tag) => {
                                        const isActive =
                                            (tag.id === 'Home' && (addressLabel === 'Home' || addressLabel === 'House')) ||
                                            (tag.id === 'Work' && (addressLabel === 'Work' || addressLabel === 'Office')) ||
                                            (tag.id === 'Other' && (addressLabel !== 'Home' && addressLabel !== 'House' && addressLabel !== 'Work' && addressLabel !== 'Office'));
                                        const TagIcon = tag.iconComp;

                                        return (
                                            <button
                                                type="button"
                                                key={tag.id}
                                                onClick={() => {
                                                    if (tag.id === 'Home') setAddressLabel('Home');
                                                    else if (tag.id === 'Work') setAddressLabel('Work');
                                                    else setAddressLabel('Other');
                                                }}
                                                className={`flex-1 flex items-center justify-center gap-2 py-2.5 rounded-full text-[13px] font-bold tracking-wide transition-all ${isActive
                                                    ? 'bg-[#FF5C00] text-white shadow-sm'
                                                    : 'text-slate-600 hover:text-slate-900 bg-transparent'
                                                    }`}
                                            >
                                                <TagIcon className="text-[16px]" />
                                                <span>{tag.label}</span>
                                            </button>
                                        );
                                    })}
                                </div>

                                {/* Building / Floor input */}
                                <div className="space-y-1">
                                    <input
                                        type="text"
                                        value={houseNo}
                                        onChange={(e) => setHouseNo(e.target.value)}
                                        placeholder="Makaan No. / Building / Floor *"
                                        className="w-full bg-white border border-slate-200 hover:border-slate-350 rounded-xl px-4 py-3 text-[14px] text-slate-800 placeholder-slate-400 focus:border-[#FF5C00] focus:ring-1 focus:ring-[#FF5C00]/25 transition-all outline-none font-semibold shadow-[0_1px_2px_rgba(0,0,0,0.015)]"
                                    />
                                </div>

                                {/* Street input */}
                                <div className="space-y-1">
                                    <input
                                        type="text"
                                        value={street}
                                        onChange={(e) => setStreet(e.target.value)}
                                        placeholder="Gali / Mohalla / Rasta (Zaroori)"
                                        className="w-full bg-white border border-slate-200 hover:border-slate-350 rounded-xl px-4 py-3 text-[14px] text-slate-800 placeholder-slate-400 focus:border-[#FF5C00] focus:ring-1 focus:ring-[#FF5C00]/25 transition-all outline-none font-semibold shadow-[0_1px_2px_rgba(0,0,0,0.015)]"
                                    />
                                </div>

                                {/* Area / Locality block with map preview */}
                                <div className="relative border border-slate-200 rounded-xl px-4 py-3.5 flex items-center justify-between gap-3 bg-white shadow-[0_1px_2px_rgba(0,0,0,0.015)]">
                                    <span className="absolute -top-2 left-4 bg-white px-1.5 text-[11px] font-bold text-slate-400 tracking-wide">
                                        Area / Locality
                                    </span>
                                    <div className="text-[13px] text-slate-550 font-semibold leading-relaxed pr-2 max-w-[70%] text-left select-none">
                                        {mohalla || userAddress || "Koi location select nahi hai"}
                                    </div>

                                    {/* Mini map thumbnail */}
                                    <div
                                        onClick={() => setIsLocationModalOpen(true)}
                                        className="w-[72px] h-[72px] rounded-xl border border-slate-200 bg-slate-50 relative overflow-hidden cursor-pointer flex flex-col items-center justify-center hover:border-[#FF5C00]/50 transition-colors shadow-sm shrink-0"
                                        style={{
                                            backgroundImage: `radial-gradient(circle, #e2e8f0 10%, transparent 11%), radial-gradient(circle, #f1f5f9 20%, transparent 21%)`,
                                            backgroundSize: '12px 12px',
                                            backgroundColor: '#f8fafc'
                                        }}
                                        title="Location badalne ke liye click karein"
                                    >
                                        {/* CSS Grid-like Roads visual */}
                                        <div className="absolute inset-0 opacity-20 pointer-events-none">
                                            <div className="absolute top-1/2 left-0 w-full h-[3px] bg-slate-400"></div>
                                            <div className="absolute top-0 left-1/3 w-[3px] h-full bg-slate-400"></div>
                                            <div className="absolute top-1/4 left-2/3 w-[3px] h-full bg-slate-400"></div>
                                        </div>

                                        {/* Pin Marker */}
                                        <MdLocationOn className="text-[24px] text-[#FF5C00] relative z-10 filter drop-shadow-[0_2px_3px_rgba(0,0,0,0.15)] animate-bounce" />

                                        {/* Change text tag */}
                                        <span className="absolute bottom-1 text-[9px] font-black text-[#FF5C00] uppercase tracking-wider bg-white/95 px-1.5 py-0.5 rounded shadow-sm z-10 border border-slate-100">
                                            Change
                                        </span>
                                    </div>
                                </div>

                                {/* Save address as input */}
                                <div className="space-y-1">
                                    <input
                                        type="text"
                                        value={addressLabel === 'Home' ? 'Home' : addressLabel === 'Work' ? 'Work' : addressLabel}
                                        onChange={(e) => setAddressLabel(e.target.value)}
                                        placeholder="Address ka Naam (Ghar, Dukan, Office) *"
                                        className="w-full bg-white border border-slate-200 hover:border-slate-350 rounded-xl px-4 py-3 text-[14px] text-slate-800 placeholder-slate-400 focus:border-[#FF5C00] focus:ring-1 focus:ring-[#FF5C00]/25 transition-all outline-none font-semibold shadow-[0_1px_2px_rgba(0,0,0,0.015)]"
                                    />
                                </div>

                                {/* Phone Number input */}
                                <div className="space-y-1">
                                    <div className="flex bg-white border border-slate-200 rounded-xl items-center focus-within:border-[#FF5C00] focus-within:ring-1 focus-within:ring-[#FF5C00]/25 transition-all shadow-[0_1px_2px_rgba(0,0,0,0.015)]">
                                        <span className="text-[13px] text-slate-450 font-bold px-4 border-r border-slate-200">+91</span>
                                        <input
                                            type="tel"
                                            maxLength={10}
                                            value={editedPhone}
                                            onChange={(e) => setEditedPhone(e.target.value.replace(/\D/g, ""))}
                                            placeholder="Mobile Number (10 digit) *"
                                            className="w-full bg-transparent p-3.5 px-4 text-[14px] text-slate-800 placeholder-slate-400 outline-none font-semibold"
                                        />
                                    </div>
                                </div>

                                {/* Collapsible instructions */}
                                <div className="pt-1">
                                    {!showInstructions ? (
                                        <button
                                            type="button"
                                            onClick={() => setShowInstructions(true)}
                                            className="text-left text-[11.5px] font-bold text-[#FF5C00] hover:text-[#e05200] transition-colors flex items-center gap-1.5 pl-1"
                                        >
                                            <MdDescription className="text-[15px]" />
                                            Add Delivery Instructions (Optional)
                                        </button>
                                    ) : (
                                        <div className="space-y-1.5 animate-in fade-in slide-in-from-top-1 duration-150">
                                            <label className="text-[11px] font-black text-slate-400 uppercase tracking-widest block pl-1">
                                                Delivery Instructions
                                            </label>
                                            <textarea
                                                value={instructions}
                                                onChange={(e) => setInstructions(e.target.value)}
                                                placeholder="e.g. Keep at gate / Call before arrival"
                                                rows={2}
                                                className="w-full bg-white border border-slate-200 hover:border-slate-350 rounded-xl p-3.5 text-[13px] text-slate-800 placeholder-slate-400 outline-none font-semibold resize-none focus:border-[#FF5C00] transition-all"
                                            />
                                        </div>
                                    )}
                                </div>
                            </div>
                        )}

                        {/* Modal Footer */}
                        <div className="px-6 py-4 bg-slate-50 border-t border-slate-100 flex items-center justify-between gap-3">
                            <div>
                                {checkoutAddressStep === 'form' && savedAddresses.length > 0 && (
                                    <button
                                        type="button"
                                        onClick={() => setCheckoutAddressStep('select')}
                                        className="px-4 py-2.5 rounded-xl border border-slate-200 hover:bg-slate-100 text-slate-550 text-xs font-black uppercase tracking-wider transition-all"
                                    >
                                        Back
                                    </button>
                                )}
                            </div>
                            <div className="flex items-center gap-3">
                                <button
                                    onClick={() => setIsAddressEditModalOpen(false)}
                                    disabled={validatingEdit}
                                    className="px-4 py-2.5 rounded-xl border border-slate-200 hover:bg-slate-100 text-slate-550 text-xs font-black uppercase tracking-wider transition-all"
                                >
                                    Cancel
                                </button>
                                {checkoutAddressStep === 'form' && (
                                    <button
                                        onClick={handleSaveAddressEdit}
                                        disabled={validatingEdit || !village.trim() || !mohalla.trim() || !editedPhone.trim() || !houseNo.trim()}
                                        className="px-5 py-2.5 rounded-xl bg-[#FF5C00] hover:bg-[#e05200] text-white text-xs font-black uppercase tracking-wider transition-all shadow-sm flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
                                    >
                                        {validatingEdit ? (
                                            <>
                                                <MdSync className="text-[16px] animate-spin" />
                                                Address save ho raha hai...
                                            </>
                                        ) : (
                                            <>
                                                <MdSave className="text-[16px]" />
                                                Pata Confirm Karein
                                            </>
                                        )}
                                    </button>
                                )}
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* Sliding Coupons Drawer Modal */}
            {isCouponDrawerOpen && (
                <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[100] flex items-end sm:items-center justify-center p-0 sm:p-4">
                    <div
                        className="bg-white rounded-t-[32px] sm:rounded-[28px] w-full sm:w-[480px] max-h-[85vh] sm:max-h-[75vh] overflow-hidden shadow-[0_20px_50px_rgba(0,0,0,0.15)] border border-slate-100 flex flex-col"
                        style={{ animation: 'slideUpCard 0.4s cubic-bezier(0.34,1.26,0.64,1) both' }}
                    >
                        {/* Drag indicator for mobile */}
                        <div className="w-12 h-1.5 bg-slate-200 rounded-full mx-auto my-3 sm:hidden shrink-0" />

                        {/* Header */}
                        <div className="px-6 pb-4 pt-1 sm:pt-6 flex items-center justify-between border-b border-slate-50 shrink-0">
                            <div>
                                <h3 className="font-extrabold text-[18px] text-slate-900 tracking-tight">Discounts aur Coupons</h3>
                                <p className="text-[11px] text-[#FF5C00] font-black uppercase tracking-wider mt-0.5">Bachat ke liye coupon lagayein</p>
                            </div>
                            <button
                                onClick={() => { setIsCouponDrawerOpen(false); setCouponError(null); }}
                                className="w-8 h-8 rounded-full bg-slate-50 hover:bg-slate-100 flex items-center justify-center text-slate-450 transition-colors"
                            >
                                <MdClose className="text-[18px]" />
                            </button>
                        </div>

                        {/* Content */}
                        <div className="p-6 space-y-5 overflow-y-auto flex-1">
                            {/* Manual Apply Input */}
                            <div className="space-y-1.5">
                                <label className="text-[11px] font-black text-slate-500 uppercase tracking-widest">Coupon Code Dalein (Enter Coupon Code)</label>
                                <div className="flex bg-slate-50 border border-slate-200 rounded-2xl items-center focus-within:border-[#FF5C00] focus-within:ring-1 focus-within:ring-[#FF5C00]/25 transition-all pr-2">
                                    <input
                                        type="text"
                                        value={couponInputText}
                                        onChange={(e) => setCouponInputText(e.target.value.toUpperCase())}
                                        placeholder="COUPON CODE DALEIN (Jaise: WELCOME50)"
                                        disabled={applyingCoupon}
                                        className="w-full bg-transparent p-3.5 text-[13px] text-slate-800 placeholder-slate-400 outline-none uppercase font-bold tracking-widest"
                                    />
                                    <button
                                        type="button"
                                        onClick={() => handleApplyCoupon(couponInputText)}
                                        disabled={applyingCoupon || !couponInputText.trim()}
                                        className="px-4.5 py-2.5 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-black uppercase tracking-wider transition-all disabled:opacity-30 disabled:cursor-not-allowed shrink-0"
                                    >
                                        {applyingCoupon ? "Lag raha hai..." : "Apply Karein"}
                                    </button>
                                </div>
                            </div>

                            {couponError && (
                                <div className="bg-rose-50 border border-rose-100 rounded-xl p-3 flex gap-2.5 items-start text-rose-700">
                                    <MdError className="text-[18px] shrink-0 mt-0.5" />
                                    <p className="text-[12px] font-bold leading-relaxed">{couponError}</p>
                                </div>
                            )}

                            {/* List of Applicable Coupons */}
                            {availableCoupons.length > 0 && (
                                <div className="space-y-3.5">
                                    <h4 className="text-[11px] font-black text-emerald-700 uppercase tracking-widest">✅ Aapke liye Uplabdh Coupons</h4>
                                    {availableCoupons.map((coupon) => (
                                        <div
                                            key={coupon._id}
                                            className="bg-emerald-50/30 border border-dashed border-emerald-350 rounded-2xl p-4 flex flex-col gap-3 relative overflow-hidden"
                                        >
                                            <div className="absolute top-0 right-0 bg-emerald-600 text-white text-[9px] font-extrabold px-3 py-1 rounded-bl-xl tracking-wider uppercase">
                                                ₹{coupon.estimatedDiscount} BACHAT
                                            </div>
                                            <div className="flex items-start gap-2.5">
                                                <div className="px-2.5 py-1 bg-white border border-dashed border-emerald-600 text-emerald-700 text-xs font-black rounded uppercase tracking-wider">
                                                    {coupon.code}
                                                </div>
                                            </div>
                                            <div>
                                                <h5 className="font-extrabold text-[13px] text-slate-850">{coupon.title}</h5>
                                                <p className="text-[11px] text-slate-500 mt-0.5 leading-relaxed font-semibold">{coupon.description}</p>
                                            </div>
                                            <div className="flex items-center justify-between border-t border-slate-100 pt-3 mt-1 text-[11px]">
                                                <span className="text-[10px] text-emerald-700 font-extrabold flex items-center gap-1">
                                                    <MdCheckCircle className="text-[14px]" />
                                                    Is order par lag sakta hai
                                                </span>
                                                <button
                                                    onClick={() => handleApplyCoupon(coupon.code)}
                                                    disabled={applyingCoupon}
                                                    className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-black uppercase tracking-wider rounded-lg transition-transform active:scale-95 shrink-0 shadow-sm"
                                                >
                                                    Apply Karein
                                                </button>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}

                            {/* List of Unapplicable Coupons */}
                            {unapplicableCoupons.length > 0 && (
                                <div className="space-y-3.5">
                                    <h4 className="text-[11px] font-black text-slate-400 uppercase tracking-widest">⚠️ Anya Coupons (Jo abhi lag nahi sakte)</h4>
                                    {unapplicableCoupons.map((coupon) => (
                                        <div
                                            key={coupon._id}
                                            className="bg-slate-50 border border-slate-200 rounded-2xl p-4 flex flex-col gap-3 relative opacity-70"
                                        >
                                            <div className="flex items-start gap-2.5">
                                                <div className="px-2.5 py-1 bg-white border border-slate-355 text-slate-500 text-xs font-black rounded uppercase tracking-wider">
                                                    {coupon.code}
                                                </div>
                                            </div>
                                            <div>
                                                <h5 className="font-bold text-[13px] text-slate-700">{coupon.title}</h5>
                                                <p className="text-[11px] text-slate-500 mt-0.5 leading-relaxed font-medium">{coupon.description}</p>
                                            </div>
                                            <div className="border-t border-slate-200/60 pt-3 mt-1 flex items-start gap-2 text-[10px] text-rose-600 font-bold leading-tight">
                                                <MdInfo className="text-[14px] shrink-0" />
                                                <span>{coupon.reason || "Terms & conditions poori nahi hain"}</span>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}

                            {availableCoupons.length === 0 && unapplicableCoupons.length === 0 && (
                                <div className="text-center py-10 flex flex-col items-center justify-center">
                                    <MdSell className="text-[48px] text-slate-300 mb-3" />
                                    <p className="text-[13px] text-slate-500 font-bold">Koi coupon uplabdh nahi hai</p>
                                    <p className="text-[11px] text-slate-400 mt-1 font-medium">Agli baar shopping par naye rewards milenge!</p>
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            )}

            {/* Location Selector Modal for Change button */}
            <LocationSelectorModal isOpen={isLocationModalOpen} onClose={() => setIsLocationModalOpen(false)} />
        </div>
    );
}
