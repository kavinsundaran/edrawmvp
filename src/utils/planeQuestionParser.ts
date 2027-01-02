/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  PlaneProblemInput,
  PlanePresetProblem,
  PlaneShape,
  RestingFeature,
  SecondInclinationTarget,
} from '../types/planes.ts';

export type DetectedTopic = 'PLANE' | 'LINE' | 'POINT';

const PLANE_KEYWORDS = [
  'lamina',
  'plate',
  'plane surface',
  'thin plate',
  'square',
  'rectangular',
  'rectangle',
  'triangular',
  'triangle',
  'equilateral',
  'isosceles',
  'pentagon',
  'pentagonal',
  'hexagon',
  'hexagonal',
  'heptagon',
  'octagon',
  'polygon',
  'circular',
  'circle',
  'semicircle',
  'semi-circle',
  'semicircular',
  'semi circular',
  'disc',
  'surface',
  'diagonal',
  'corner',
  'edge on hp',
  'edge on vp',
  'side on hp',
  'side on vp',
];

export function isPlaneQuestionText(text: string): boolean {
  const lower = (text || '').toLowerCase();
  if (!lower.trim()) return false;
  // Strong plane shape keywords
  if (
    /\b(lamina|square|rectang(?:le|ular)|triang(?:le|ular)|pentagon(?:al)?|hexagon(?:al)?|heptagon(?:al)?|octagon(?:al)?|polygon|semi-?circ(?:le|ular)|circular\s+(?:lamina|plate|disc)|plane\s+surface|circle\s+of\s+(?:dia|diameter|radius))\b/i.test(
      lower
    )
  ) {
    return true;
  }
  const hits = PLANE_KEYWORDS.filter((kw) => lower.includes(kw)).length;
  return hits >= 2;
}

export function detectEngineeringTopic(text: string): DetectedTopic {
  const lower = (text || '').toLowerCase();
  if (isPlaneQuestionText(lower)) return 'PLANE';
  if (/\bline\b|true\s*length|\bdep\b|front\s*view\s*length|top\s*view\s*length|traces|\bht\b|\bvt\b/i.test(lower)) {
    return 'LINE';
  }
  if (/\bpoint\b/i.test(lower)) {
    return 'POINT';
  }
  return 'LINE';
}

export interface ParsedPlaneExtraction {
  input: PlaneProblemInput;
  extractedNotes: string[];
  warnings: string[];
  missingFields: string[];
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
}

export function createDefaultPlaneInput(): PlaneProblemInput {
  return {
    shape: 'SQUARE',
    isRegular: true,
    sidesCount: 4,
    sideLength: 40,
    secondaryLength: 60,
    diameter: 50,
    diagonalLength: null,
    labelStart: 'A',
    initialPlane: 'HP',
    restingOn: 'HP',
    restingFeature: 'EDGE',
    offsetFromHp: 0,
    offsetFromVp: 20,
    thetaDeg: 45,
    phiDeg: 90,
    baseEdgeInclinationPlane: 'VP',
    baseEdgeInclinationDeg: 30,
    cornerRestingOn: 'HP',
    diagonalOrDiameterType: 'NONE',
    diagonalOrDiameterPlane: 'VP',
    diagonalOrDiameterDeg: 0,
    secondTarget: 'RESTING_EDGE',
    secondAngleDeg: 30,
    solvingMethod: 'CHANGE_OF_POSITION',
    projectionSystem: 'FIRST_ANGLE',
    requestedViews: 'BOTH',
    showTraces: false,
    showAuxiliary: false,
    questionText:
      'A square lamina ABCD of 40 mm side rests on one of its edges on the HP with its surface inclined at 45° to the HP and the resting edge inclined at 30° to the VP. Draw its projections.',
  };
}

export function parsePlaneQuestion(rawText: string): ParsedPlaneExtraction {
  const text = (rawText || '').trim();
  const lower = text.toLowerCase();
  const extractedNotes: string[] = [];
  const warnings: string[] = [];
  const missingFields: string[] = [];

  // 1. Identify Shape
  let shape: PlaneShape = 'SQUARE';
  let sidesCount = 4;
  if (/\bsemi-?circ(?:le|ular)\b/i.test(lower)) {
    shape = 'SEMICIRCLE';
    extractedNotes.push('Shape: Semicircular lamina');
  } else if (/\bcirc(?:le|ular)\b|\bdisc\b/i.test(lower)) {
    shape = 'CIRCLE';
    extractedNotes.push('Shape: Circular lamina');
  } else if (/\bequilateral\s+triang(?:le|ular)\b|\btriang(?:le|ular)\b/i.test(lower)) {
    if (/\bisosceles\b/i.test(lower)) {
      shape = 'ISOSCELES_TRIANGLE';
      extractedNotes.push('Shape: Isosceles triangle');
    } else {
      shape = 'EQUILATERAL_TRIANGLE';
      extractedNotes.push('Shape: Equilateral triangle');
    }
    sidesCount = 3;
  } else if (/\brectang(?:le|ular)\b/i.test(lower)) {
    shape = 'RECTANGLE';
    sidesCount = 4;
    extractedNotes.push('Shape: Rectangular lamina');
  } else if (/\bsquare\b/i.test(lower)) {
    shape = 'SQUARE';
    sidesCount = 4;
    extractedNotes.push('Shape: Square lamina');
  } else if (/\bpentagon(?:al)?\b/i.test(lower)) {
    shape = 'PENTAGON';
    sidesCount = 5;
    extractedNotes.push('Shape: Regular pentagon');
  } else if (/\bhexagon(?:al)?\b/i.test(lower)) {
    shape = 'HEXAGON';
    sidesCount = 6;
    extractedNotes.push('Shape: Regular hexagon');
  } else if (/\bheptagon(?:al)?\b/i.test(lower)) {
    shape = 'POLYGON';
    sidesCount = 7;
    extractedNotes.push('Shape: Regular heptagon (7 sides)');
  } else if (/\boctagon(?:al)?\b/i.test(lower)) {
    shape = 'POLYGON';
    sidesCount = 8;
    extractedNotes.push('Shape: Regular octagon (8 sides)');
  } else {
    const ngonMatch = lower.match(/\b(\d+)\s*-?\s*(?:sided|gon)\b/i);
    if (ngonMatch) {
      shape = 'POLYGON';
      sidesCount = Math.max(3, Math.min(12, parseInt(ngonMatch[1], 10)));
      extractedNotes.push(`Shape: Regular ${sidesCount}-gon`);
    } else {
      warnings.push('Plane shape was not explicitly named; defaulted to Square for preview.');
    }
  }

  // 2. Extract Dimensions (NEVER silently invent missing essential dimensions!)
  let sideLength: number | null = null;
  let secondaryLength: number | null = null;
  let diameter: number | null = null;
  let diagonalLength: number | null = null;

  if (shape === 'CIRCLE' || shape === 'SEMICIRCLE') {
    const diaMatch =
      lower.match(/(?:dia(?:meter)?|ø)\s*(?:of|=|:)?\s*(\d+(?:\.\d+)?)\s*mm/i) ||
      lower.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:in\s*)?dia(?:meter)?/i);
    const radMatch =
      lower.match(/radius\s*(?:of|=|:)?\s*(\d+(?:\.\d+)?)\s*mm/i) ||
      lower.match(/(\d+(?:\.\d+)?)\s*mm\s*radius/i);
    if (diaMatch) {
      diameter = parseFloat(diaMatch[1]);
      extractedNotes.push(`Diameter: ${diameter} mm`);
    } else if (radMatch) {
      diameter = parseFloat(radMatch[1]) * 2;
      extractedNotes.push(`Radius: ${parseFloat(radMatch[1])} mm (Diameter = ${diameter} mm)`);
    } else {
      missingFields.push('Diameter or radius (mm)');
    }
  } else if (shape === 'RECTANGLE' || shape === 'ISOSCELES_TRIANGLE') {
    const rectCross = lower.match(/(\d+(?:\.\d+)?)\s*(?:mm)?\s*[x×]\s*(\d+(?:\.\d+)?)\s*mm/i);
    const baseMatch = lower.match(/base\s*(?:of|=|:)?\s*(\d+(?:\.\d+)?)\s*mm/i);
    const heightMatch = lower.match(/(?:height|altitude|length)\s*(?:of|=|:)?\s*(\d+(?:\.\d+)?)\s*mm/i);
    const sidesAndMatch = lower.match(/sides?\s*(\d+(?:\.\d+)?)\s*mm\s*(?:and|by)\s*(\d+(?:\.\d+)?)\s*mm/i);
    if (rectCross) {
      sideLength = parseFloat(rectCross[1]);
      secondaryLength = parseFloat(rectCross[2]);
      extractedNotes.push(`Dimensions: ${sideLength} mm × ${secondaryLength} mm`);
    } else if (sidesAndMatch) {
      sideLength = parseFloat(sidesAndMatch[1]);
      secondaryLength = parseFloat(sidesAndMatch[2]);
      extractedNotes.push(`Sides: ${sideLength} mm × ${secondaryLength} mm`);
    } else {
      if (baseMatch) sideLength = parseFloat(baseMatch[1]);
      if (heightMatch) secondaryLength = parseFloat(heightMatch[1]);
      if (sideLength === null) {
        const genericSide = lower.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:wide|width|base|side)/i);
        if (genericSide) sideLength = parseFloat(genericSide[1]);
      }
      if (sideLength === null) missingFields.push('Base / width dimension (mm)');
      if (secondaryLength === null) missingFields.push('Height / second side dimension (mm)');
    }
  } else {
    const sideMatch =
      lower.match(/(?:side|edge|sides)\s*(?:of|length|=|:)?\s*(\d+(?:\.\d+)?)\s*mm/i) ||
      lower.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:side|sides|long\s*side|edge)/i) ||
      lower.match(/\bof\s*(\d+(?:\.\d+)?)\s*mm\b/i);
    const diagMatch = lower.match(/diagonal\s*(?:of|length|=|:)?\s*(\d+(?:\.\d+)?)\s*mm/i);
    if (sideMatch) {
      sideLength = parseFloat(sideMatch[1]);
      extractedNotes.push(`Side length: ${sideLength} mm`);
    }
    if (diagMatch) {
      diagonalLength = parseFloat(diagMatch[1]);
      extractedNotes.push(`Diagonal: ${diagonalLength} mm`);
    }
    if (sideLength === null && !(shape === 'SQUARE' && diagonalLength !== null)) {
      missingFields.push('Side length (mm)');
    }
  }

  // 3. Extract Starting Vertex Label
  let labelStart = 'A';
  const labelMatch = text.match(/\b(?:lamina|plate|square|rectangle|triangle|pentagon|hexagon|plane)\s+([A-Z])[A-Z]{2,7}\b/);
  if (labelMatch) {
    labelStart = labelMatch[1].toUpperCase();
  }

  // 4. Determine Resting Plane & Initial Plane
  const restsOnHp = /\brest(?:s|ing)?\s+(?:on|in)\s+(?:one\s+of\s+its\s+\w+\s+)?(?:on\s+|in\s+)?(?:the\s+)?hp\b|\b(?:corner|edge|side|diameter)\s+(?:is\s+)?(?:on|in)\s+(?:the\s+)?hp\b/i.test(
    lower
  );
  const restsOnVp = /\brest(?:s|ing)?\s+(?:on|in)\s+(?:one\s+of\s+its\s+\w+\s+)?(?:on\s+|in\s+)?(?:the\s+)?vp\b|\b(?:corner|edge|side|diameter)\s+(?:is\s+)?(?:on|in)\s+(?:the\s+)?vp\b/i.test(
    lower
  );

  const surfaceParHp = /\b(?:surface|plane|lamina|plate)\s+(?:is\s+)?parallel\s+to\s+(?:the\s+)?hp\b|\bparallel\s+to\s+(?:the\s+)?hp\b/i.test(
    lower
  );
  const surfaceParVp = /\b(?:surface|plane|lamina|plate)\s+(?:is\s+)?parallel\s+to\s+(?:the\s+)?vp\b|\bparallel\s+to\s+(?:the\s+)?vp\b/i.test(
    lower
  );
  const surfacePerpHp = /\b(?:surface|plane|lamina|plate)?\s*(?:is\s+)?perpendicular\s+to\s+(?:the\s+)?hp\b/i.test(
    lower
  );
  const surfacePerpVp = /\b(?:surface|plane|lamina|plate)?\s*(?:is\s+)?perpendicular\s+to\s+(?:the\s+)?vp\b/i.test(
    lower
  );

  let initialPlane: 'HP' | 'VP' = 'HP';
  let restingOn: 'HP' | 'VP' | 'FREE' = 'HP';

  if (restsOnVp && !restsOnHp) {
    initialPlane = 'VP';
    restingOn = 'VP';
    extractedNotes.push('Initial / Resting Plane: VP');
  } else if (restsOnHp && !restsOnVp) {
    initialPlane = 'HP';
    restingOn = 'HP';
    extractedNotes.push('Initial / Resting Plane: HP');
  } else if (surfaceParVp && !surfaceParHp) {
    initialPlane = 'VP';
    restingOn = 'FREE';
    extractedNotes.push('Surface initially parallel to VP');
  } else if (surfaceParHp && !surfaceParVp) {
    initialPlane = 'HP';
    restingOn = 'FREE';
    extractedNotes.push('Surface initially parallel to HP');
  } else if (surfacePerpHp && !surfacePerpVp) {
    initialPlane = 'VP';
    restingOn = 'FREE';
  } else if (surfacePerpVp && !surfacePerpHp) {
    initialPlane = 'HP';
    restingOn = 'FREE';
  }

  // 5. Resting Feature (Corner vs Edge vs Diameter)
  let restingFeature: RestingFeature = 'EDGE';
  if (/\bcorner\b|\bvertex\b|\bpoint\b/i.test(lower)) {
    restingFeature = 'CORNER';
    extractedNotes.push('Resting Feature: Corner');
  } else if (/\bdiameter\b/i.test(lower)) {
    restingFeature = 'DIAMETER';
    extractedNotes.push('Resting Feature: Diameter');
  } else if (/\bedge\b|\bside\b/i.test(lower)) {
    restingFeature = 'EDGE';
    extractedNotes.push('Resting Feature: Edge / Side');
  } else if (shape === 'CIRCLE') {
    restingFeature = 'CORNER';
  }

  // 6. Offsets above HP / in front of VP
  let offsetFromHp = 0;
  let offsetFromVp = 20;
  const aboveHpMatch = lower.match(/(\d+(?:\.\d+)?)\s*mm\s*above\s*(?:the\s*)?hp/i);
  const inFrontVpMatch = lower.match(/(\d+(?:\.\d+)?)\s*mm\s*in\s*front\s*of\s*(?:the\s*)?vp/i);
  if (aboveHpMatch) {
    offsetFromHp = parseFloat(aboveHpMatch[1]);
    if (!restsOnHp && initialPlane === 'HP') restingOn = 'FREE';
    extractedNotes.push(`Height above HP: ${offsetFromHp} mm`);
  }
  if (inFrontVpMatch) {
    offsetFromVp = parseFloat(inFrontVpMatch[1]);
    if (!restsOnVp && initialPlane === 'VP') restingOn = 'FREE';
    extractedNotes.push(`Distance in front of VP: ${offsetFromVp} mm`);
  }

  // 7. Inclinations with HP & VP
  let thetaDeg = initialPlane === 'HP' ? 0 : 90;
  let phiDeg = initialPlane === 'VP' ? 0 : 90;
  let secondTarget: SecondInclinationTarget = 'NONE';
  let secondAngleDeg = 0;

  // Match explicit surface inclination vs edge/diagonal inclination
  const hpAngleMatch =
    lower.match(/(?:surface|plane|lamina|plate|makes|inclined)\s*(?:is\s*)?(?:at\s*)?(?:an\s*angle\s*(?:of\s*)?)?(\d+(?:\.\d+)?)\s*(?:°|deg|degrees)?\s*(?:to|with)\s*(?:the\s*)?hp/i) ||
    lower.match(/(\d+(?:\.\d+)?)\s*(?:°|deg|degrees)?\s*(?:to|with)\s*(?:the\s*)?hp/i);
  const vpAngleMatch =
    lower.match(/(?:surface|plane|lamina|plate|makes|inclined)\s*(?:is\s*)?(?:at\s*)?(?:an\s*angle\s*(?:of\s*)?)?(\d+(?:\.\d+)?)\s*(?:°|deg|degrees)?\s*(?:to|with)\s*(?:the\s*)?vp/i) ||
    lower.match(/(\d+(?:\.\d+)?)\s*(?:°|deg|degrees)?\s*(?:to|with)\s*(?:the\s*)?vp/i);

  const edgeInclinedVp = lower.match(
    /(?:edge|side|resting\s+edge|resting\s+side|base)\s+(?:[a-z]{1,2}\s+)?(?:(?:on|in)\s+(?:the\s+)?hp\s+)?(?:is\s+)?(?:inclined\s+(?:at\s*)?|makes\s*(?:an\s*angle\s*(?:of\s*)?)?)(\d+(?:\.\d+)?)\s*(?:°|deg|degrees)?\s*(?:to|with)\s*(?:the\s*)?vp/i
  );
  const edgeInclinedHp = lower.match(
    /(?:edge|side|resting\s+edge|resting\s+side|base)\s+(?:[a-z]{1,2}\s+)?(?:(?:on|in)\s+(?:the\s+)?vp\s+)?(?:is\s+)?(?:inclined\s+(?:at\s*)?|makes\s*(?:an\s*angle\s*(?:of\s*)?)?)(\d+(?:\.\d+)?)\s*(?:°|deg|degrees)?\s*(?:to|with)\s*(?:the\s*)?hp/i
  );
  const diagInclinedVp = lower.match(
    /(?:diagonal|diameter|median)\s+(?:(?:[a-z]{1,2}\s+)?(?:(?:passing\s+)?through\s+[^.,;]*?)?)?(?:is\s+)?(?:inclined\s+(?:at\s*)?|makes\s*(?:an\s*angle\s*(?:of\s*)?)?)(\d+(?:\.\d+)?)\s*(?:°|deg|degrees)?\s*(?:to|with)\s*(?:the\s*)?vp/i
  );
  const diagInclinedHp = lower.match(
    /(?:diagonal|diameter|median)\s+(?:(?:[a-z]{1,2}\s+)?(?:(?:passing\s+)?through\s+[^.,;]*?)?)?(?:is\s+)?(?:inclined\s+(?:at\s*)?|makes\s*(?:an\s*angle\s*(?:of\s*)?)?)(\d+(?:\.\d+)?)\s*(?:°|deg|degrees)?\s*(?:to|with)\s*(?:the\s*)?hp/i
  );

  if (surfaceParHp) {
    thetaDeg = 0;
  } else if (surfacePerpHp) {
    thetaDeg = 90;
  } else if (hpAngleMatch && !edgeInclinedHp && !diagInclinedHp) {
    thetaDeg = parseFloat(hpAngleMatch[1]);
  }

  if (surfaceParVp) {
    phiDeg = 0;
  } else if (surfacePerpVp) {
    phiDeg = 90;
  } else if (vpAngleMatch && !edgeInclinedVp && !diagInclinedVp) {
    phiDeg = parseFloat(vpAngleMatch[1]);
  }

  if (initialPlane === 'HP') {
    if (diagInclinedVp) {
      secondTarget = /\bdiameter\b/.test(diagInclinedVp[0]) ? 'DIAMETER' : 'DIAGONAL';
      secondAngleDeg = parseFloat(diagInclinedVp[1]);
      extractedNotes.push(`Diagonal/Diameter at ${secondAngleDeg}° to VP`);
    } else if (edgeInclinedVp) {
      secondTarget = 'RESTING_EDGE';
      secondAngleDeg = parseFloat(edgeInclinedVp[1]);
      extractedNotes.push(`Resting edge at ${secondAngleDeg}° to VP`);
    } else if (vpAngleMatch && !surfacePerpVp && !surfaceParVp) {
      // Check if it was surface angle to VP
      const hasSurfaceBoth =
        /(?:surface|plane|lamina)\s+(?:is\s+)?inclined/.test(lower) &&
        vpAngleMatch &&
        hpAngleMatch;
      if (hasSurfaceBoth || thetaDeg > 0) {
        if (/\b(?:edge|side)\b/.test(lower) && /\bparallel\s+to\s+(?:the\s+)?vp\b/.test(lower)) {
          secondTarget = 'PARALLEL_REFERENCE';
          secondAngleDeg = 0;
        } else if (vpAngleMatch) {
          // Determine whether surface angle or edge angle
          if (/\b(?:surface|plane)\b[^.]*\bto\s*(?:the\s*)?vp\b/.test(lower)) {
            secondTarget = 'SURFACE_ANGLE';
            secondAngleDeg = parseFloat(vpAngleMatch[1]);
            phiDeg = secondAngleDeg;
          } else {
            secondTarget = 'RESTING_EDGE';
            secondAngleDeg = parseFloat(vpAngleMatch[1]);
          }
        }
      }
    } else if (/\b(?:edge|side)\s+(?:is\s+)?parallel\s+to\s+(?:the\s+)?vp\b/i.test(lower)) {
      secondTarget = 'PARALLEL_REFERENCE';
      secondAngleDeg = 0;
      extractedNotes.push('Edge parallel to VP');
    } else if (/\b(?:edge|side)\s+(?:is\s+)?perpendicular\s+to\s+(?:the\s+)?vp\b/i.test(lower)) {
      secondTarget = 'PERPENDICULAR_REFERENCE';
      secondAngleDeg = 90;
      extractedNotes.push('Edge perpendicular to VP');
    }
  } else {
    // initialPlane === 'VP'
    if (diagInclinedHp) {
      secondTarget = /\bdiameter\b/.test(diagInclinedHp[0]) ? 'DIAMETER' : 'DIAGONAL';
      secondAngleDeg = parseFloat(diagInclinedHp[1]);
      extractedNotes.push(`Diagonal/Diameter at ${secondAngleDeg}° to HP`);
    } else if (edgeInclinedHp) {
      secondTarget = 'RESTING_EDGE';
      secondAngleDeg = parseFloat(edgeInclinedHp[1]);
      extractedNotes.push(`Resting edge at ${secondAngleDeg}° to HP`);
    } else if (hpAngleMatch && !surfacePerpHp && !surfaceParHp) {
      if (/\b(?:surface|plane)\b[^.]*\bto\s*(?:the\s*)?hp\b/.test(lower)) {
        secondTarget = 'SURFACE_ANGLE';
        secondAngleDeg = parseFloat(hpAngleMatch[1]);
        thetaDeg = secondAngleDeg;
      } else {
        secondTarget = 'RESTING_EDGE';
        secondAngleDeg = parseFloat(hpAngleMatch[1]);
      }
    } else if (/\b(?:edge|side)\s+(?:is\s+)?parallel\s+to\s+(?:the\s+)?hp\b/i.test(lower)) {
      secondTarget = 'PARALLEL_REFERENCE';
      secondAngleDeg = 0;
    } else if (/\b(?:edge|side)\s+(?:is\s+)?perpendicular\s+to\s+(?:the\s+)?hp\b/i.test(lower)) {
      secondTarget = 'PERPENDICULAR_REFERENCE';
      secondAngleDeg = 90;
    }
  }

  // Contradiction check in natural text
  if (surfaceParHp && hpAngleMatch && parseFloat(hpAngleMatch[1]) > 0) {
    warnings.push(
      `Contradictory phrasing: question mentions both "parallel to HP" and "${hpAngleMatch[1]}° to HP".`
    );
  }
  if (surfaceParVp && vpAngleMatch && parseFloat(vpAngleMatch[1]) > 0) {
    warnings.push(
      `Contradictory phrasing: question mentions both "parallel to VP" and "${vpAngleMatch[1]}° to VP".`
    );
  }

  const solvingMethod = /\bauxiliary\b|\bx1y1\b|\bchange\s+of\s+reference\b/i.test(lower)
    ? 'AUXILIARY_PLANE'
    : 'CHANGE_OF_POSITION';

  const showTraces = /\btraces?\b|\bht\b|\bvt\b/i.test(lower);
  const showAuxiliary = /\bauxiliary\b/i.test(lower);
  const requestedViews =
    /\bonly\s+top\s+view\b/i.test(lower)
      ? 'TOP_ONLY'
      : /\bonly\s+front\s+view\b/i.test(lower)
      ? 'FRONT_ONLY'
      : 'BOTH';

  const projectionSystem = /\bthird[- ]angle\b/i.test(lower) ? 'THIRD_ANGLE' : 'FIRST_ANGLE';

  const isRegular = shape !== 'RECTANGLE' && shape !== 'SEMICIRCLE' && shape !== 'ISOSCELES_TRIANGLE';

  const input: PlaneProblemInput = {
    shape,
    isRegular,
    sidesCount,
    sideLength,
    secondaryLength,
    diameter,
    diagonalLength,
    labelStart,
    initialPlane,
    restingOn,
    restingFeature,
    offsetFromHp,
    offsetFromVp,
    thetaDeg,
    phiDeg,
    baseEdgeInclinationPlane: initialPlane === 'HP' ? 'VP' : 'HP',
    baseEdgeInclinationDeg: secondTarget === 'RESTING_EDGE' ? secondAngleDeg : 0,
    cornerRestingOn: restingFeature === 'CORNER' ? restingOn : 'HP',
    diagonalOrDiameterType: secondTarget === 'DIAGONAL' ? 'DIAGONAL' : secondTarget === 'DIAMETER' ? 'DIAMETER' : 'NONE',
    diagonalOrDiameterPlane: initialPlane === 'HP' ? 'VP' : 'HP',
    diagonalOrDiameterDeg: secondTarget === 'DIAGONAL' || secondTarget === 'DIAMETER' ? secondAngleDeg : 0,
    secondTarget,
    secondAngleDeg,
    solvingMethod,
    projectionSystem,
    requestedViews,
    showTraces,
    showAuxiliary,
    questionText: text,
  };

  return {
    input,
    extractedNotes,
    warnings,
    missingFields,
    confidence: missingFields.length === 0 && warnings.length === 0 ? 'HIGH' : missingFields.length > 0 ? 'LOW' : 'MEDIUM',
  };
}

/**
 * Curated Preset Problems covering all 12+ Syllabus & Verification Scenarios
 */
export const PLANE_PRESET_PROBLEMS: PlanePresetProblem[] = [
  {
    id: 'plane-sq-par-hp',
    title: '1. Square Lamina Parallel to HP',
    category: 'Basic Parallel',
    questionText:
      'A square lamina ABCD of 45 mm side is parallel to the HP and 25 mm above it, with one edge perpendicular to VP and 20 mm in front of VP. Draw its projections.',
    input: {
      shape: 'SQUARE',
      sidesCount: 4,
      sideLength: 45,
      secondaryLength: 45,
      diameter: null,
      diagonalLength: null,
      labelStart: 'A',
      initialPlane: 'HP',
      restingOn: 'FREE',
      restingFeature: 'EDGE',
      offsetFromHp: 25,
      offsetFromVp: 20,
      thetaDeg: 0,
      phiDeg: 90,
      secondTarget: 'NONE',
      secondAngleDeg: 0,
      solvingMethod: 'CHANGE_OF_POSITION',
      projectionSystem: 'FIRST_ANGLE',
      requestedViews: 'BOTH',
      showTraces: false,
      showAuxiliary: false,
    },
  },
  {
    id: 'plane-sq-par-vp',
    title: '2. Square Lamina Parallel to VP',
    category: 'Basic Parallel',
    questionText:
      'A square lamina ABCD of 45 mm side is parallel to the VP and 25 mm in front of it, with its lower edge 20 mm above HP. Draw its projections.',
    input: {
      shape: 'SQUARE',
      sidesCount: 4,
      sideLength: 45,
      secondaryLength: 45,
      diameter: null,
      diagonalLength: null,
      labelStart: 'A',
      initialPlane: 'VP',
      restingOn: 'FREE',
      restingFeature: 'EDGE',
      offsetFromHp: 20,
      offsetFromVp: 25,
      thetaDeg: 90,
      phiDeg: 0,
      secondTarget: 'NONE',
      secondAngleDeg: 0,
      solvingMethod: 'CHANGE_OF_POSITION',
      projectionSystem: 'FIRST_ANGLE',
      requestedViews: 'BOTH',
      showTraces: false,
      showAuxiliary: false,
    },
  },
  {
    id: 'plane-rect-incl-hp',
    title: '3. Rectangular Lamina Inclined to HP',
    category: 'Single Inclination',
    questionText:
      'A rectangular plate ABCD of 35 mm × 55 mm rests on its shorter edge on the HP with its surface inclined at 40° to the HP and resting edge perpendicular to VP. Draw its projections.',
    input: {
      shape: 'RECTANGLE',
      sidesCount: 4,
      sideLength: 35,
      secondaryLength: 55,
      diameter: null,
      diagonalLength: null,
      labelStart: 'A',
      initialPlane: 'HP',
      restingOn: 'HP',
      restingFeature: 'EDGE',
      offsetFromHp: 0,
      offsetFromVp: 20,
      thetaDeg: 40,
      phiDeg: 90,
      secondTarget: 'NONE',
      secondAngleDeg: 0,
      solvingMethod: 'CHANGE_OF_POSITION',
      projectionSystem: 'FIRST_ANGLE',
      requestedViews: 'BOTH',
      showTraces: true,
      showAuxiliary: false,
    },
  },
  {
    id: 'plane-rect-incl-vp',
    title: '4. Rectangular Lamina Inclined to VP',
    category: 'Single Inclination',
    questionText:
      'A rectangular lamina PQRS of 35 mm × 55 mm rests on its shorter edge in the VP with its surface inclined at 35° to the VP. Draw its projections.',
    input: {
      shape: 'RECTANGLE',
      sidesCount: 4,
      sideLength: 35,
      secondaryLength: 55,
      diameter: null,
      diagonalLength: null,
      labelStart: 'P',
      initialPlane: 'VP',
      restingOn: 'VP',
      restingFeature: 'EDGE',
      offsetFromHp: 20,
      offsetFromVp: 0,
      thetaDeg: 90,
      phiDeg: 35,
      secondTarget: 'NONE',
      secondAngleDeg: 0,
      solvingMethod: 'CHANGE_OF_POSITION',
      projectionSystem: 'FIRST_ANGLE',
      requestedViews: 'BOTH',
      showTraces: true,
      showAuxiliary: false,
    },
  },
  {
    id: 'plane-tri-incl-hp',
    title: '5. Triangular Lamina Inclined to HP',
    category: 'Edge on HP',
    questionText:
      'An equilateral triangle ABC of 50 mm side rests on one of its edges on HP. The surface is inclined at 45° to the HP and the resting edge makes 30° with VP.',
    input: {
      shape: 'EQUILATERAL_TRIANGLE',
      sidesCount: 3,
      sideLength: 50,
      secondaryLength: null,
      diameter: null,
      diagonalLength: null,
      labelStart: 'A',
      initialPlane: 'HP',
      restingOn: 'HP',
      restingFeature: 'EDGE',
      offsetFromHp: 0,
      offsetFromVp: 20,
      thetaDeg: 45,
      phiDeg: 90,
      secondTarget: 'RESTING_EDGE',
      secondAngleDeg: 30,
      solvingMethod: 'CHANGE_OF_POSITION',
      projectionSystem: 'FIRST_ANGLE',
      requestedViews: 'BOTH',
      showTraces: false,
      showAuxiliary: false,
    },
  },
  {
    id: 'plane-tri-incl-vp',
    title: '6. Triangular Lamina Inclined to VP',
    category: 'Edge on VP',
    questionText:
      'An equilateral triangular lamina PQR of 50 mm side rests on one edge in VP, surface inclined at 40° to VP, and the resting edge inclined at 35° to HP.',
    input: {
      shape: 'EQUILATERAL_TRIANGLE',
      sidesCount: 3,
      sideLength: 50,
      secondaryLength: null,
      diameter: null,
      diagonalLength: null,
      labelStart: 'P',
      initialPlane: 'VP',
      restingOn: 'VP',
      restingFeature: 'EDGE',
      offsetFromHp: 20,
      offsetFromVp: 0,
      thetaDeg: 90,
      phiDeg: 40,
      secondTarget: 'RESTING_EDGE',
      secondAngleDeg: 35,
      solvingMethod: 'CHANGE_OF_POSITION',
      projectionSystem: 'FIRST_ANGLE',
      requestedViews: 'BOTH',
      showTraces: false,
      showAuxiliary: false,
    },
  },
  {
    id: 'plane-incl-both',
    title: '7. Plane Inclined to Both HP & VP (Surface θ + φ)',
    category: 'Dual Inclination',
    questionText:
      'A regular pentagon ABCDE of 35 mm side rests on one corner on HP with its surface inclined at 45° to the HP and 60° to the VP. Draw its projections.',
    input: {
      shape: 'PENTAGON',
      sidesCount: 5,
      sideLength: 35,
      secondaryLength: null,
      diameter: null,
      diagonalLength: null,
      labelStart: 'A',
      initialPlane: 'HP',
      restingOn: 'HP',
      restingFeature: 'CORNER',
      offsetFromHp: 0,
      offsetFromVp: 20,
      thetaDeg: 45,
      phiDeg: 60,
      secondTarget: 'SURFACE_ANGLE',
      secondAngleDeg: 60,
      solvingMethod: 'CHANGE_OF_POSITION',
      projectionSystem: 'FIRST_ANGLE',
      requestedViews: 'BOTH',
      showTraces: true,
      showAuxiliary: false,
    },
  },
  {
    id: 'plane-hex-edge-hp',
    title: '8. Hexagon Resting on Edge on HP',
    category: 'Edge Rest',
    questionText:
      'A regular hexagonal lamina ABCDEF of 30 mm side has one of its edges in HP. Its surface is inclined at 45° to HP and the resting edge makes 35° with VP.',
    input: {
      shape: 'HEXAGON',
      sidesCount: 6,
      sideLength: 30,
      secondaryLength: null,
      diameter: null,
      diagonalLength: null,
      labelStart: 'A',
      initialPlane: 'HP',
      restingOn: 'HP',
      restingFeature: 'EDGE',
      offsetFromHp: 0,
      offsetFromVp: 20,
      thetaDeg: 45,
      phiDeg: 90,
      secondTarget: 'RESTING_EDGE',
      secondAngleDeg: 35,
      solvingMethod: 'CHANGE_OF_POSITION',
      projectionSystem: 'FIRST_ANGLE',
      requestedViews: 'BOTH',
      showTraces: false,
      showAuxiliary: true,
    },
  },
  {
    id: 'plane-hex-corner-hp',
    title: '9. Hexagon Resting on Corner on HP',
    category: 'Corner Rest',
    questionText:
      'A regular hexagon ABCDEF of 30 mm side rests on one of its corners on HP such that the surface is inclined at 45° to HP and the diagonal through the resting corner makes 30° with VP.',
    input: {
      shape: 'HEXAGON',
      sidesCount: 6,
      sideLength: 30,
      secondaryLength: null,
      diameter: null,
      diagonalLength: null,
      labelStart: 'A',
      initialPlane: 'HP',
      restingOn: 'HP',
      restingFeature: 'CORNER',
      offsetFromHp: 0,
      offsetFromVp: 20,
      thetaDeg: 45,
      phiDeg: 90,
      secondTarget: 'DIAGONAL',
      secondAngleDeg: 30,
      solvingMethod: 'CHANGE_OF_POSITION',
      projectionSystem: 'FIRST_ANGLE',
      requestedViews: 'BOTH',
      showTraces: false,
      showAuxiliary: false,
    },
  },
  {
    id: 'plane-sq-diagonal',
    title: '10. Square with Diagonal Reference (Apparent β)',
    category: 'Diagonal Reference',
    questionText:
      'A square plate ABCD of 40 mm side rests on corner A on HP with its surface inclined at 35° to HP and diagonal AC inclined at 40° to VP. Draw its projections.',
    input: {
      shape: 'SQUARE',
      sidesCount: 4,
      sideLength: 40,
      secondaryLength: 40,
      diameter: null,
      diagonalLength: null,
      labelStart: 'A',
      initialPlane: 'HP',
      restingOn: 'HP',
      restingFeature: 'CORNER',
      offsetFromHp: 0,
      offsetFromVp: 20,
      thetaDeg: 35,
      phiDeg: 90,
      secondTarget: 'DIAGONAL',
      secondAngleDeg: 40,
      solvingMethod: 'CHANGE_OF_POSITION',
      projectionSystem: 'FIRST_ANGLE',
      requestedViews: 'BOTH',
      showTraces: false,
      showAuxiliary: false,
    },
  },
  {
    id: 'plane-circle-hp',
    title: '11. Circular Lamina Inclined to HP & VP (Ellipse)',
    category: 'Circle / Auxiliary',
    questionText:
      'A circular lamina of 50 mm diameter rests on HP on a point of its circumference with its surface inclined at 45° to HP and the diameter through that point inclined at 30° to VP.',
    input: {
      shape: 'CIRCLE',
      sidesCount: 12,
      sideLength: null,
      secondaryLength: null,
      diameter: 50,
      diagonalLength: null,
      labelStart: 'A',
      initialPlane: 'HP',
      restingOn: 'HP',
      restingFeature: 'CORNER',
      offsetFromHp: 0,
      offsetFromVp: 20,
      thetaDeg: 45,
      phiDeg: 90,
      secondTarget: 'DIAMETER',
      secondAngleDeg: 30,
      solvingMethod: 'CHANGE_OF_POSITION',
      projectionSystem: 'FIRST_ANGLE',
      requestedViews: 'BOTH',
      showTraces: false,
      showAuxiliary: false,
    },
  },
  {
    id: 'plane-semi-aux',
    title: '12. Semicircular Lamina (Auxiliary Plane X₁Y₁)',
    category: 'Semicircle / Aux',
    questionText:
      'A semicircular lamina of 56 mm diameter rests on its straight diameter edge on HP with its surface inclined at 45° to HP and the diameter inclined at 35° to VP using the auxiliary plane method.',
    input: {
      shape: 'SEMICIRCLE',
      sidesCount: 7,
      sideLength: null,
      secondaryLength: null,
      diameter: 56,
      diagonalLength: null,
      labelStart: 'A',
      initialPlane: 'HP',
      restingOn: 'HP',
      restingFeature: 'DIAMETER',
      offsetFromHp: 0,
      offsetFromVp: 20,
      thetaDeg: 45,
      phiDeg: 90,
      secondTarget: 'RESTING_EDGE',
      secondAngleDeg: 35,
      solvingMethod: 'AUXILIARY_PLANE',
      projectionSystem: 'FIRST_ANGLE',
      requestedViews: 'BOTH',
      showTraces: false,
      showAuxiliary: true,
    },
  },
];
