export interface FarDistanceBand {
  fromKm: number;
  toKm?: number;
  fee: number;
  label?: string;
}

export interface FarBandDraft {
  fromKm: string;
  toKm: string;
  fee: string;
  label: string;
}

export interface BandValidationResult {
  isValid: boolean;
  formError: string | null;
  rowErrors: Record<number, string[]>;
}

export function bandsToDrafts(bands?: FarDistanceBand[]): FarBandDraft[] {
  if (!Array.isArray(bands)) return [];
  return bands.map((b) => ({
    fromKm: b.fromKm !== undefined && b.fromKm !== null ? String(b.fromKm) : "",
    toKm: b.toKm !== undefined && b.toKm !== null ? String(b.toKm) : "",
    fee: b.fee !== undefined && b.fee !== null ? String(b.fee) : "",
    label: b.label ? String(b.label) : "",
  }));
}

/**
 * Validates far-distance bands against the zone's radiusKm, mirroring server rules.
 * Returns form-level error (e.g. active with 0 bands) and per-row errors keyed by original row index.
 */
export function validateFarDistanceBands(
  active: boolean,
  drafts: FarBandDraft[],
  radiusKm: number
): BandValidationResult {
  const rowErrors: Record<number, string[]> = {};
  const addRowError = (idx: number, msg: string) => {
    if (!rowErrors[idx]) rowErrors[idx] = [];
    rowErrors[idx].push(msg);
  };

  if (!active) {
    return { isValid: true, formError: null, rowErrors };
  }

  if (drafts.length === 0) {
    return {
      isValid: false,
      formError: "Add at least one band when far-away delivery charge is enabled.",
      rowErrors,
    };
  }

  if (drafts.length > 6) {
    return {
      isValid: false,
      formError: "At most 6 far-distance bands are allowed.",
      rowErrors,
    };
  }

  const parsedRows: Array<{
    origIdx: number;
    fromKm: number;
    toKm: number | null;
    fee: number;
  }> = [];

  for (let i = 0; i < drafts.length; i++) {
    const d = drafts[i];
    const fromTrim = d.fromKm.trim();
    const toTrim = d.toKm.trim();
    const feeTrim = d.fee.trim();

    const fromNum = Number(fromTrim);
    const fromValid = fromTrim !== "" && Number.isFinite(fromNum) && fromNum >= 0;
    if (!fromValid) {
      addRowError(i, "From (KM) is required and must be >= 0.");
    } else if (Number.isFinite(radiusKm) && fromNum >= radiusKm) {
      addRowError(i, `From (${fromNum} km) must be less than zone radius (${radiusKm} km).`);
    }

    let toNum: number | null = null;
    if (toTrim !== "") {
      const parsedTo = Number(toTrim);
      if (!Number.isFinite(parsedTo)) {
        addRowError(i, "To (KM) must be a valid number.");
      } else {
        toNum = parsedTo;
        if (fromValid && toNum <= fromNum) {
          addRowError(i, `To (${toNum} km) must be greater than From (${fromNum} km).`);
        }
        if (Number.isFinite(radiusKm) && toNum > radiusKm) {
          addRowError(i, `To (${toNum} km) exceeds zone radius (${radiusKm} km).`);
        }
      }
    }

    const feeNum = Number(feeTrim);
    if (feeTrim === "" || !Number.isFinite(feeNum) || feeNum < 0 || !Number.isInteger(feeNum)) {
      addRowError(i, "Fee (₹) is required and must be a whole number >= 0.");
    }

    if (d.label.trim().length > 40) {
      addRowError(i, "Label cannot exceed 40 characters.");
    }

    if (fromValid) {
      parsedRows.push({
        origIdx: i,
        fromKm: fromNum,
        toKm: toNum,
        fee: Number.isFinite(feeNum) ? feeNum : 0,
      });
    }
  }

  // Sort by From ascending before checking open-ended rule and overlaps
  const sorted = [...parsedRows].sort((a, b) => a.fromKm - b.fromKm);

  for (let i = 0; i < sorted.length; i++) {
    const curr = sorted[i];
    if (curr.toKm === null && i < sorted.length - 1) {
      addRowError(curr.origIdx, "Empty 'To' (up to zone radius) is only allowed on the last band.");
    }
    if (i > 0) {
      const prev = sorted[i - 1];
      if (prev.toKm !== null && curr.fromKm < prev.toKm) {
        addRowError(
          curr.origIdx,
          `Overlaps with ${prev.fromKm}–${prev.toKm} km band; 'From' must be >= ${prev.toKm} km.`
        );
      }
    }
  }

  const hasRowErrors = Object.keys(rowErrors).length > 0;
  return {
    isValid: !hasRowErrors,
    formError: null,
    rowErrors,
  };
}

/**
 * Cleans and sorts band drafts into the payload format expected by the server.
 */
export function cleanFarDistanceBands(drafts: FarBandDraft[]): FarDistanceBand[] {
  return drafts
    .map((d) => {
      const fromKm = Number(d.fromKm);
      const fee = Math.round(Number(d.fee));
      const toTrim = d.toKm.trim();
      const labelTrim = d.label.trim();

      const band: FarDistanceBand = {
        fromKm: Number.isFinite(fromKm) ? fromKm : 0,
        fee: Number.isFinite(fee) ? fee : 0,
      };
      if (toTrim !== "") {
        const toKm = Number(toTrim);
        if (Number.isFinite(toKm)) {
          band.toKm = toKm;
        }
      }
      if (labelTrim.length > 0) {
        band.label = labelTrim.slice(0, 40);
      }
      return band;
    })
    .sort((a, b) => a.fromKm - b.fromKm);
}

export interface FarFeePreviewInput {
  baseDeliveryFee: number;
  baseDistanceKm: number;
  extraFeePerKm: number;
  minDeliveryFee: number;
  maxDeliveryFee: number;
  freeDeliveryThreshold: number;
  surgeActive: boolean;
  surgeMultiplier: number;
  radiusKm: number;
  farDistanceFeeActive: boolean;
  bands: FarBandDraft[];
  distanceKm: number;
  orderValue: number;
}

export interface FarFeePreviewResult {
  roundedDistance: number;
  beyondRadius: boolean;
  standardDeliveryFee: number;
  isFreeStandard: boolean;
  farAwayFee: number;
  matchedBandLabel: string;
  totalDeliveryFee: number;
}

/**
 * Pure preview calculator mirroring server billCalculator.ts logic.
 * No server call; preview only.
 */
export function computeFarFeePreview(input: FarFeePreviewInput): FarFeePreviewResult {
  const {
    baseDeliveryFee,
    baseDistanceKm,
    extraFeePerKm,
    minDeliveryFee,
    maxDeliveryFee,
    freeDeliveryThreshold,
    surgeActive,
    surgeMultiplier,
    radiusKm,
    farDistanceFeeActive,
    bands,
    distanceKm,
    orderValue,
  } = input;

  const roundedDistance = Math.round(distanceKm * 10) / 10;
  const beyondRadius = Number.isFinite(radiusKm) && roundedDistance > radiusKm;

  let rawDelivery = baseDeliveryFee;
  if (distanceKm > baseDistanceKm) {
    rawDelivery += (distanceKm - baseDistanceKm) * extraFeePerKm;
  }
  let standardDeliveryFee = Math.ceil(
    Math.min(maxDeliveryFee, Math.max(minDeliveryFee, rawDelivery))
  );

  const isFreeStandard = orderValue >= freeDeliveryThreshold;
  if (isFreeStandard) {
    standardDeliveryFee = 0;
  }

  if (surgeActive && surgeMultiplier > 1.0) {
    standardDeliveryFee = Math.ceil(standardDeliveryFee * surgeMultiplier);
  }

  let farAwayFee = 0;
  let matchedBandLabel = "";

  if (farDistanceFeeActive && bands.length > 0 && !beyondRadius) {
    const cleaned = cleanFarDistanceBands(bands);
    for (const band of cleaned) {
      const upper = band.toKm !== undefined ? band.toKm : radiusKm;
      if (roundedDistance > band.fromKm && roundedDistance <= upper) {
        farAwayFee = band.fee;
        matchedBandLabel = band.label || "";
        break;
      }
    }
  }

  return {
    roundedDistance,
    beyondRadius,
    standardDeliveryFee,
    isFreeStandard,
    farAwayFee,
    matchedBandLabel,
    totalDeliveryFee: standardDeliveryFee + farAwayFee,
  };
}
