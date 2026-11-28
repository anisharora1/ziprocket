import express from "express";
import {
    createDeliveryZone,
    getAllDeliveryZones,
    getDeliveryZoneById,
    updateDeliveryZone,
    deleteDeliveryZone,
    checkDeliveryFeasibilityAndFee,
    calculateBillDetails
} from "../controllers/deliveryZoneController";
import { protect, authorize } from "../middlewares/authMiddleware";
import { validateObjectId } from "../middlewares/authSecurityMiddleware";
import { validateRequest } from "../middlewares/validateRequest";
import { createDeliveryZoneSchema, updateDeliveryZoneSchema } from "../validators/schemas";

const router = express.Router();

router.post("/", protect, authorize("admin"), validateRequest({ body: createDeliveryZoneSchema }), createDeliveryZone);
router.get("/", getAllDeliveryZones);
router.get("/:id", validateObjectId(["id"]), getDeliveryZoneById);
router.put("/:id", protect, authorize("admin"), validateObjectId(["id"]), validateRequest({ body: updateDeliveryZoneSchema }), updateDeliveryZone);
router.delete("/:id", protect, authorize("admin"), validateObjectId(["id"]), deleteDeliveryZone);

// Validation / fee endpoint for checkout
router.post("/check-feasibility", checkDeliveryFeasibilityAndFee);
router.post("/calculate-bill", calculateBillDetails);

export default router;
