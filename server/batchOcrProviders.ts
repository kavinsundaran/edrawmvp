/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { GoogleGenAI } from '@google/genai';
import path from 'path';
import fs from 'fs';
import {
  type BatchExtractionPayload,
  type BatchOperatingMode,
  type BatchProviderId,
  type EngineeringObjectType,
  type FieldDisagreement,
  type ProjectionInfoItem,
  type ProviderCapabilityMatrix,
  type TypedAngle,
  type TypedDimension,
  type ExtractedSymbol,
} from '../src/types/batchOcr.ts';
import {
  compareExtractions,
  createEmptyExtractionPayload,
  normalizeUnit,
  runEngineeringChecks,
  shouldTriggerSelectiveVerification,
} from '../src/utils/batchOcr/schemaValidator.ts';
import { normalizeMasterOcrText } from '../src/utils/straightLineMasterSolver.ts';
import { isPlaneQuestionText } from '../src/utils/planeQuestionParser.ts';
import { runOptimizedTesseract } from './tesseractOptimizer.ts';
import { interpretStraightLineDomain } from '../src/utils/batchOcr/straightLineDomainKnowledge.ts';

export interface ProviderExtractInput {
  base64Data: string; // raw base64 without data: prefix
  mimeType: string;
  filename: string;
  questionId: string;
  model?: string;
  cropHint?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface ProviderExtractResult {
  ok: boolean;
  provider: BatchProviderId;
  model: string | null;
  latency_ms: number;
  extraction?: BatchExtractionPayload;
  error_code?: string;
  error_message?: string;
}

export interface BatchOcrProviderAdapter {
  readonly id: BatchProviderId;
  getCapabilities(): ProviderCapabilityMatrix;
  extract(input: ProviderExtractInput): Promise<ProviderExtractResult>;
}

const DEFAULT_GEMINI_MODEL = 'gemini-helium';
const ALLOWED_GEMINI_MODELS = ['gemini-helium', 'gemini-3.8-flash'];

/**
 * Validates OLLAMA_BASE_URL to prevent SSRF attacks:
 * Only allows http:/https: pointing to loopback or explicitly configured hostnames without embedded credentials.
 */
function parseSafeOllamaUrl(): { valid: boolean; baseUrl: string | null; reason: string } {
  const raw = (process.env.OLLAMA_BASE_URL || '').trim();
  if (!raw) {
    return { valid: false, baseUrl: null, reason: 'OLLAMA_BASE_URL is not configured.' };
  }
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { valid: false, baseUrl: null, reason: 'OLLAMA_BASE_URL must use http or https.' };
    }
    if (parsed.username || parsed.password) {
      return { valid: false, baseUrl: null, reason: 'OLLAMA_BASE_URL must not contain credentials.' };
    }
    const host = parsed.hostname.toLowerCase();
    const allowlistEnv = (process.env.OLLAMA_ALLOWED_HOSTS || 'localhost,127.0.0.1,::1')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (!allowlistEnv.includes(host)) {
      return {
        valid: false,
        baseUrl: null,
        reason: `Host "${host}" is not in OLLAMA_ALLOWED_HOSTS.`,
      };
    }
    return { valid: true, baseUrl: parsed.origin, reason: 'Configured' };
  } catch {
    return { valid: false, baseUrl: null, reason: 'Invalid OLLAMA_BASE_URL format.' };
  }
}

function getGeminiClient(): { client: GoogleGenAI | null; configured: boolean } {
  const key = (process.env.GEMINI_API_KEY || '').trim();
  if (!key) {
    return { client: null, configured: false };
  }
  const client = new GoogleGenAI({
    apiKey: key,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
  return { client, configured: true };
}

const GEMINI_EXTRACTION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'question_number',
    'question_text',
    'object_type',
    'object_name',
    'dimensions',
    'angles',
    'symbols',
    'projection_information',
    'geometric_constraints',
    'required_task',
    'missing_information',
  ],
  properties: {
    question_number: { type: ['string', 'null'] },
    question_text: { type: ['string', 'null'] },
    object_type: { type: 'string', enum: ['LINE', 'PLANE', 'POINT', 'SOLID', 'UNKNOWN'] },
    object_name: { type: ['string', 'null'] },
    dimensions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['label', 'raw_text', 'value', 'unit', 'status', 'origin'],
        properties: {
          label: { type: 'string' },
          raw_text: { type: ['string', 'null'] },
          value: { type: ['number', 'null'] },
          unit: { type: 'string', enum: ['mm', 'cm', 'm', 'in', 'deg', 'rad', 'unknown'] },
          status: {
            type: 'string',
            enum: ['extracted', 'missing', 'unreadable', 'ambiguous', 'not_applicable'],
          },
          origin: {
            type: 'string',
            enum: ['visual_observation', 'inferred_notation', 'engineering_rule'],
          },
        },
      },
    },
    angles: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'label',
          'reference_plane',
          'angle_type',
          'raw_text',
          'value_deg',
          'status',
          'origin',
        ],
        properties: {
          label: { type: 'string' },
          reference_plane: {
            type: 'string',
            enum: ['HP', 'VP', 'XY', 'AIP', 'AVP', 'UNKNOWN'],
          },
          angle_type: { type: 'string', enum: ['true', 'apparent', 'unknown'] },
          raw_text: { type: ['string', 'null'] },
          value_deg: { type: ['number', 'null'] },
          status: {
            type: 'string',
            enum: ['extracted', 'missing', 'unreadable', 'ambiguous', 'not_applicable'],
          },
          origin: {
            type: 'string',
            enum: ['visual_observation', 'inferred_notation', 'engineering_rule'],
          },
        },
      },
    },
    symbols: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['raw_symbol', 'literal_meaning', 'inferred_meaning', 'status', 'origin'],
        properties: {
          raw_symbol: { type: 'string' },
          literal_meaning: { type: ['string', 'null'] },
          inferred_meaning: { type: ['string', 'null'] },
          status: { type: 'string', enum: ['extracted', 'ambiguous', 'unreadable'] },
          origin: { type: 'string', enum: ['visual_observation', 'inferred_notation'] },
        },
      },
    },
    projection_information: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['category', 'raw_text', 'normalized_value', 'status', 'origin'],
        properties: {
          category: {
            type: 'string',
            enum: [
              'projection_method',
              'reference_plane',
              'orientation',
              'resting_condition',
              'trace',
              'quadrant',
              'other',
            ],
          },
          raw_text: { type: 'string' },
          normalized_value: { type: ['string', 'null'] },
          status: { type: 'string', enum: ['extracted', 'ambiguous', 'missing'] },
          origin: {
            type: 'string',
            enum: ['visual_observation', 'inferred_notation', 'engineering_rule'],
          },
        },
      },
    },
    geometric_constraints: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['description', 'raw_text', 'status', 'origin'],
        properties: {
          description: { type: 'string' },
          raw_text: { type: ['string', 'null'] },
          status: { type: 'string', enum: ['extracted', 'ambiguous', 'missing'] },
          origin: {
            type: 'string',
            enum: ['visual_observation', 'inferred_notation', 'engineering_rule'],
          },
        },
      },
    },
    required_task: { type: ['string', 'null'] },
    missing_information: { type: 'array', items: { type: 'string' } },
  },
};

const EXTRACTION_SYSTEM_INSTRUCTION = `You are a precision Engineering Graphics OCR extraction engine.
Your job is to transcribe ONE engineering-drawing question image faithfully without inventing, solving, or completing missing values.

Rules:
1. Extract only what is visibly printed/drawn in the image. If any number, unit, symbol, or label is unclear, cropped, or unreadable, set status to "ambiguous" or "unreadable" and list it in missing_information.
2. NEVER assume units (e.g., do not invent "mm" if no unit is visible; use "unknown").
3. Distinguish visual observations ("visual_observation") from inferred notation ("inferred_notation").
4. Preserve raw_text verbatim for question_text, dimensions, angles, and symbols.
5. Classify object_type as LINE, PLANE, POINT, SOLID, or UNKNOWN.
6. Return strictly valid JSON matching the requested schema.`;

function mapModelJsonToPayload(raw: any): BatchExtractionPayload {
  const payload = createEmptyExtractionPayload();
  if (!raw || typeof raw !== 'object') {
    throw new Error('Model returned non-object JSON payload.');
  }

  const qNum = typeof raw.question_number === 'string' && raw.question_number.trim() ? raw.question_number.trim() : null;
  payload.question_number = {
    value: qNum,
    raw_text: qNum,
    evidence_regions: [],
    status: qNum ? 'extracted' : 'not_extracted',
    origin: 'visual_observation',
  };

  const qText = typeof raw.question_text === 'string' && raw.question_text.trim() ? raw.question_text.trim() : null;
  payload.question_text = {
    value: qText,
    raw_text: qText,
    evidence_regions: [],
    status: qText ? 'extracted' : 'unreadable',
    origin: 'visual_observation',
  };

  const allowedTypes = new Set<EngineeringObjectType>(['LINE', 'PLANE', 'POINT', 'SOLID', 'UNKNOWN']);
  payload.object_type = allowedTypes.has(raw.object_type) ? raw.object_type : 'UNKNOWN';

  const objName = typeof raw.object_name === 'string' && raw.object_name.trim() ? raw.object_name.trim() : null;
  payload.object_name = {
    value: objName,
    raw_text: objName,
    evidence_regions: [],
    status: objName ? 'extracted' : 'not_extracted',
    origin: 'visual_observation',
  };

  const reqTask = typeof raw.required_task === 'string' && raw.required_task.trim() ? raw.required_task.trim() : null;
  payload.required_task = {
    value: reqTask,
    raw_text: reqTask,
    evidence_regions: [],
    status: reqTask ? 'extracted' : 'not_extracted',
    origin: 'visual_observation',
  };

  payload.dimensions = Array.isArray(raw.dimensions)
    ? raw.dimensions.map((d: any, idx: number): TypedDimension => ({
        id: `dim_${idx + 1}`,
        label: typeof d?.label === 'string' && d.label.trim() ? d.label.trim() : `Dimension ${idx + 1}`,
        raw_text: typeof d?.raw_text === 'string' ? d.raw_text : null,
        value: typeof d?.value === 'number' && Number.isFinite(d.value) ? d.value : null,
        unit: normalizeUnit(d?.unit),
        evidence_regions: [],
        status: d?.status || 'extracted',
        origin: d?.origin || 'visual_observation',
      }))
    : [];

  payload.angles = Array.isArray(raw.angles)
    ? raw.angles.map((a: any, idx: number): TypedAngle => ({
        id: `ang_${idx + 1}`,
        label: typeof a?.label === 'string' && a.label.trim() ? a.label.trim() : `Angle ${idx + 1}`,
        reference_plane: ['HP', 'VP', 'XY', 'AIP', 'AVP'].includes(a?.reference_plane)
          ? a.reference_plane
          : 'UNKNOWN',
        angle_type: ['true', 'apparent'].includes(a?.angle_type) ? a.angle_type : 'unknown',
        raw_text: typeof a?.raw_text === 'string' ? a.raw_text : null,
        value_deg: typeof a?.value_deg === 'number' && Number.isFinite(a.value_deg) ? a.value_deg : null,
        evidence_regions: [],
        status: a?.status || 'extracted',
        origin: a?.origin || 'visual_observation',
      }))
    : [];

  payload.symbols = Array.isArray(raw.symbols)
    ? raw.symbols.map((s: any, idx: number): ExtractedSymbol => ({
        id: `sym_${idx + 1}`,
        raw_symbol: typeof s?.raw_symbol === 'string' ? s.raw_symbol : '',
        literal_meaning: typeof s?.literal_meaning === 'string' ? s.literal_meaning : null,
        inferred_meaning: typeof s?.inferred_meaning === 'string' ? s.inferred_meaning : null,
        status: s?.status || 'extracted',
        origin: s?.origin || 'visual_observation',
        evidence_regions: [],
      }))
    : [];

  payload.projection_information = Array.isArray(raw.projection_information)
    ? raw.projection_information.map((p: any, idx: number): ProjectionInfoItem => ({
        id: `proj_${idx + 1}`,
        category: [
          'projection_method',
          'reference_plane',
          'orientation',
          'resting_condition',
          'trace',
          'quadrant',
        ].includes(p?.category)
          ? p.category
          : 'other',
        raw_text: typeof p?.raw_text === 'string' ? p.raw_text : '',
        normalized_value: typeof p?.normalized_value === 'string' ? p.normalized_value : null,
        status: p?.status || 'extracted',
        origin: p?.origin || 'visual_observation',
        evidence_regions: [],
      }))
    : [];

  payload.geometric_constraints = Array.isArray(raw.geometric_constraints)
    ? raw.geometric_constraints.map((c: any, idx: number) => ({
        id: `con_${idx + 1}`,
        description: typeof c?.description === 'string' ? c.description : '',
        raw_text: typeof c?.raw_text === 'string' ? c.raw_text : null,
        status: c?.status || 'extracted',
        origin: c?.origin || 'visual_observation',
      }))
    : [];

  payload.missing_information = Array.isArray(raw.missing_information)
    ? raw.missing_information.filter((m: any) => typeof m === 'string' && m.trim()).map((m: string) => m.trim())
    : [];

  return payload;
}

/**
 * Deterministic text-to-payload parser used by local Tesseract OCR adapter.
 * Explicitly separates direct visual matches from inferred notation.
 */
export function parseRawTextToBatchPayload(rawText: string): BatchExtractionPayload {
  const payload = createEmptyExtractionPayload();
  const original = (rawText || '').trim();
  const normalized = normalizeMasterOcrText(original);
  const lower = normalized.toLowerCase();

  if (!original) {
    payload.question_text.status = 'unreadable';
    payload.missing_information.push('OCR produced empty text from image.');
    return payload;
  }

  payload.question_text = {
    value: original,
    raw_text: original,
    evidence_regions: [{ id: 'ev_text', label: 'Full OCR transcription', raw_text: original, source: 'original' }],
    status: original.length < 15 ? 'ambiguous' : 'extracted',
    origin: 'visual_observation',
  };

  // Question number detection
  const qNumMatch = original.match(/^\s*(?:Q\.?|Question|Ex\.?|Problem|Fig\.?)?\s*(\d{1,3}[a-z]?)[).:\-\s]/i);
  if (qNumMatch) {
    payload.question_number = {
      value: qNumMatch[1],
      raw_text: qNumMatch[0].trim(),
      evidence_regions: [],
      status: 'extracted',
      origin: 'visual_observation',
    };
  }

  // Object type classification
  if (isPlaneQuestionText(normalized)) {
    payload.object_type = 'PLANE';
  } else if (/\b(prism|pyramid|cylinder|cone|cube|tetrahedron|sphere|solid)\b/i.test(normalized)) {
    payload.object_type = 'SOLID';
  } else if (/\bline\b|true\s*length|\bdep\b|front\s*view\s*length|top\s*view\s*length|end\s*projector|\bht\b|\bvt\b/i.test(normalized)) {
    payload.object_type = 'LINE';
  } else if (/\bpoint\b/i.test(normalized)) {
    payload.object_type = 'POINT';
  } else {
    payload.object_type = 'UNKNOWN';
    payload.missing_information.push('Could not reliably classify object type from OCR text.');
  }

  // Object name (e.g. "line AB", "pentagonal lamina ABCDE", "point P")
  const nameMatch = normalized.match(/\b(?:line|point|lamina|plate|plane|prism|pyramid|triangle|square|rectangle|pentagon|hexagon)\s+([A-Z]{1,6})\b/);
  if (nameMatch) {
    payload.object_name = {
      value: nameMatch[1],
      raw_text: nameMatch[0],
      evidence_regions: [],
      status: 'extracted',
      origin: 'visual_observation',
    };
  }

  // Extract dimensions with explicit contextual labels (do NOT invent units!)
  const dims: TypedDimension[] = [];
  const pushDim = (label: string, rawMatch: string, valStr: string, unitStr?: string) => {
    const value = Number(valStr);
    if (!Number.isFinite(value)) return;
    const unit = normalizeUnit(unitStr);
    dims.push({
      id: `dim_${dims.length + 1}`,
      label,
      raw_text: rawMatch.trim(),
      value,
      unit,
      evidence_regions: [{ id: `ev_dim_${dims.length + 1}`, raw_text: rawMatch.trim(), source: 'original' }],
      status: unit === 'unknown' ? 'ambiguous' : 'extracted',
      origin: 'visual_observation',
    });
  };

  const labeledPatterns: Array<{ label: string; re: RegExp }> = [
    { label: 'True Length', re: /(?:true\s*length|\btl\b|length\s+of(?:\s+the)?\s+line(?:\s+[A-Z]+)?|is)\s*[:=]?\s*(-?\d+(?:\.\d+)?)\s*(mm|cm|m|in)?\s*long\b/gi },
    { label: 'True Length', re: /(?:true\s*length|\btl\b)\s*(?:is|of|=|:)?\s*(-?\d+(?:\.\d+)?)\s*(mm|cm|m|in)?\b/gi },
    { label: 'Front View Length', re: /(?:front\s*view|elevation|\bel\b)\s*(?:length|measures|is|of|=|:)?\s*(-?\d+(?:\.\d+)?)\s*(mm|cm|m|in)?\b/gi },
    { label: 'Top View Length', re: /(?:top\s*view|plan|\bpl\b)\s*(?:length|measures|is|of|=|:)?\s*(-?\d+(?:\.\d+)?)\s*(mm|cm|m|in)?\b/gi },
    { label: 'DEP', re: /(?:distance\s+between\s+(?:the\s+)?end\s+projectors|\bdep\b)\s*(?:is|of|=|:)?\s*(-?\d+(?:\.\d+)?)\s*(mm|cm|m|in)?\b/gi },
    { label: 'Diameter', re: /(?:diameter|dia\.?|Ø)\s*(?:is|of|=|:)?\s*(-?\d+(?:\.\d+)?)\s*(mm|cm|m|in)?\b/gi },
    { label: 'Radius', re: /(?:radius)\s*(?:is|of|=|:)?\s*(-?\d+(?:\.\d+)?)\s*(mm|cm|m|in)?\b/gi },
    { label: 'Side Length', re: /(?:side|edge)\s*(?:length|of|is|=|:)?\s*(-?\d+(?:\.\d+)?)\s*(mm|cm|m|in)?\b/gi },
    { label: 'Distance above HP', re: /(-?\d+(?:\.\d+)?)\s*(mm|cm|m|in)?\s+above\s+(?:the\s+)?hp\b/gi },
    { label: 'Distance below HP', re: /(-?\d+(?:\.\d+)?)\s*(mm|cm|m|in)?\s+below\s+(?:the\s+)?hp\b/gi },
    { label: 'Distance in front of VP', re: /(-?\d+(?:\.\d+)?)\s*(mm|cm|m|in)?\s+in\s*front\s+of\s+(?:the\s+)?vp\b/gi },
    { label: 'Distance behind VP', re: /(-?\d+(?:\.\d+)?)\s*(mm|cm|m|in)?\s+behind\s+(?:the\s+)?vp\b/gi },
  ];

  const seenDimKeys = new Set<string>();
  for (const pat of labeledPatterns) {
    let m: RegExpExecArray | null;
    while ((m = pat.re.exec(normalized)) !== null) {
      const key = `${pat.label}:${m[1]}:${normalizeUnit(m[2])}`;
      if (!seenDimKeys.has(key)) {
        seenDimKeys.add(key);
        pushDim(pat.label, m[0], m[1], m[2]);
      }
    }
  }

  // Generic unit-tagged dimension fallback if none matched specifically
  if (dims.length === 0) {
    const genRe = /(-?\d+(?:\.\d+)?)\s*(mm|cm|m|in)\b/gi;
    let m: RegExpExecArray | null;
    let count = 1;
    while ((m = genRe.exec(normalized)) !== null) {
      pushDim(`Dimension ${count++}`, m[0], m[1], m[2]);
    }
  }
  payload.dimensions = dims;

  // Extract angles
  const angles: TypedAngle[] = [];
  const seenAngKeys = new Set<string>();
  const anglePatterns: Array<{
    label: string;
    plane: TypedAngle['reference_plane'];
    angleType: TypedAngle['angle_type'];
    re: RegExp;
  }> = [
    {
      label: 'Inclination to HP (θ)',
      plane: 'HP',
      angleType: 'true',
      re: /(?:inclined\s+(?:at\s+)?(?:an\s+angle\s+of\s+)?|θ\s*=|theta\s*=)\s*(-?\d+(?:\.\d+)?)\s*(?:°|deg(?:rees?)?)\s*(?:to|with)?\s*(?:the\s+)?hp\b/gi,
    },
    {
      label: 'Inclination to VP (φ)',
      plane: 'VP',
      angleType: 'true',
      re: /(?:inclined\s+(?:at\s+)?(?:an\s+angle\s+of\s+)?|φ\s*[:=]\s*|phi\s*[:=]\s*)(-?\d+(?:\.\d+)?)\s*(?:°|deg(?:rees?)?)\s*(?:to|with)?\s*(?:the\s+)?vp\b/gi,
    },
    {
      label: 'Inclination to HP (θ)',
      plane: 'HP',
      angleType: 'true',
      re: /\b(?:θ|theta)\s*[:=]\s*(-?\d+(?:\.\d+)?)\s*(?:°|deg(?:rees?)?)?/gi,
    },
    {
      label: 'Inclination to VP (φ)',
      plane: 'VP',
      angleType: 'true',
      re: /\b(?:φ|phi)\s*[:=]\s*(-?\d+(?:\.\d+)?)\s*(?:°|deg(?:rees?)?)?/gi,
    },
    {
      label: 'Apparent FV Angle (α)',
      plane: 'HP',
      angleType: 'apparent',
      re: /\b(?:α|alpha|apparent\s+fv\s+angle)\s*[:=]?\s*(-?\d+(?:\.\d+)?)\s*(?:°|deg(?:rees?)?)?/gi,
    },
    {
      label: 'Apparent TV Angle (β)',
      plane: 'VP',
      angleType: 'apparent',
      re: /\b(?:β|beta|apparent\s+tv\s+angle)\s*[:=]?\s*(-?\d+(?:\.\d+)?)\s*(?:°|deg(?:rees?)?)?/gi,
    },
    {
      label: 'Angle to XY',
      plane: 'XY',
      angleType: 'unknown',
      re: /(-?\d+(?:\.\d+)?)\s*(?:°|deg(?:rees?)?)\s*(?:to|with)\s*(?:the\s+)?xy\b/gi,
    },
  ];

  for (const pat of anglePatterns) {
    let m: RegExpExecArray | null;
    while ((m = pat.re.exec(normalized)) !== null) {
      const val = Number(m[1]);
      if (!Number.isFinite(val)) continue;
      const key = `${pat.plane}:${pat.angleType}:${val}`;
      if (!seenAngKeys.has(key)) {
        seenAngKeys.add(key);
        angles.push({
          id: `ang_${angles.length + 1}`,
          label: pat.label,
          reference_plane: pat.plane,
          angle_type: pat.angleType,
          raw_text: m[0].trim(),
          value_deg: val,
          evidence_regions: [{ id: `ev_ang_${angles.length + 1}`, raw_text: m[0].trim(), source: 'original' }],
          status: 'extracted',
          origin: 'visual_observation',
        });
      }
    }
  }
  payload.angles = angles;

  // Symbols: distinguish literal detection vs inferred meaning
  const symbols: ExtractedSymbol[] = [];
  const symbolDefs: Array<{ re: RegExp; sym: string; literal: string; inferred: string }> = [
    { re: /Ø|∅|\bdia(?:meter)?\b/i, sym: 'Ø', literal: 'Circle-slash / diameter token', inferred: 'Diameter' },
    { re: /θ|\btheta\b/i, sym: 'θ', literal: 'Greek theta', inferred: 'True inclination to HP' },
    { re: /φ|\bphi\b/i, sym: 'φ', literal: 'Greek phi', inferred: 'True inclination to VP' },
    { re: /\bHT\b/, sym: 'HT', literal: 'Uppercase HT', inferred: 'Horizontal Trace' },
    { re: /\bVT\b/, sym: 'VT', literal: 'Uppercase VT', inferred: 'Vertical Trace' },
    { re: /\bXY\b/i, sym: 'XY', literal: 'Reference line label', inferred: 'HP-VP intersection line' },
    { re: /[a-z][′']/i, sym: "a'", literal: 'Lowercase letter with prime', inferred: 'Front view projection point' },
  ];
  for (const def of symbolDefs) {
    if (def.re.test(original)) {
      symbols.push({
        id: `sym_${symbols.length + 1}`,
        raw_symbol: def.sym,
        literal_meaning: def.literal,
        inferred_meaning: def.inferred,
        status: 'extracted',
        origin: 'inferred_notation',
        evidence_regions: [],
      });
    }
  }
  payload.symbols = symbols;

  // Projection information & orientation
  const projInfo: ProjectionInfoItem[] = [];
  const addProj = (cat: ProjectionInfoItem['category'], raw: string, normVal: string) => {
    projInfo.push({
      id: `proj_${projInfo.length + 1}`,
      category: cat,
      raw_text: raw,
      normalized_value: normVal,
      status: 'extracted',
      origin: 'visual_observation',
      evidence_regions: [],
    });
  };

  if (/parallel\s+to\s+(?:the\s+)?hp\b/i.test(lower)) addProj('orientation', 'parallel to HP', 'parallel_to_HP');
  if (/parallel\s+to\s+(?:the\s+)?vp\b/i.test(lower)) addProj('orientation', 'parallel to VP', 'parallel_to_VP');
  if (/perpendicular\s+to\s+(?:the\s+)?hp\b/i.test(lower)) addProj('orientation', 'perpendicular to HP', 'perpendicular_to_HP');
  if (/perpendicular\s+to\s+(?:the\s+)?vp\b/i.test(lower)) addProj('orientation', 'perpendicular to VP', 'perpendicular_to_VP');
  if (/first\s+angle|1st\s+angle/i.test(lower)) addProj('projection_method', 'First angle projection', 'first_angle');
  if (/third\s+angle|3rd\s+angle/i.test(lower)) addProj('projection_method', 'Third angle projection', 'third_angle');
  if (/resting\s+on\s+(?:the\s+)?hp|side\s+on\s+hp|edge\s+on\s+hp|corner\s+on\s+hp/i.test(lower)) {
    addProj('resting_condition', 'Resting on HP', 'resting_on_HP');
  }
  if (/resting\s+on\s+(?:the\s+)?vp|side\s+on\s+vp|edge\s+on\s+vp|corner\s+on\s+vp/i.test(lower)) {
    addProj('resting_condition', 'Resting on VP', 'resting_on_VP');
  }
  payload.projection_information = projInfo;

  // Required task detection
  const taskMatch = original.match(/(draw|find|determine|construct|obtain|show)\s+[^.?!]{8,140}/i);
  if (taskMatch) {
    payload.required_task = {
      value: taskMatch[0].trim(),
      raw_text: taskMatch[0].trim(),
      evidence_regions: [],
      status: 'extracted',
      origin: 'visual_observation',
    };
  }

  return payload;
}

class GeminiInteractionsAdapter implements BatchOcrProviderAdapter {
  readonly id: BatchProviderId = 'gemini_interactions';

  getCapabilities(): ProviderCapabilityMatrix {
    const hasKey = Boolean((process.env.GEMINI_API_KEY || '').trim());
    return {
      id: this.id,
      label: 'Gemini Interactions API (Vision)',
      description: 'Server-side multimodal extraction with strict JSON schema via ai.interactions.create.',
      configured: hasKey,
      status_reason: hasKey
        ? 'Configured on server via GEMINI_API_KEY.'
        : 'Unavailable: GEMINI_API_KEY is not set in the server environment.',
      default_model: DEFAULT_GEMINI_MODEL,
      supported_models: ALLOWED_GEMINI_MODELS,
      capabilities: {
        structuredJson: true,
        multiImageSingleRequest: true,
        confidenceScores: false,
        concurrentInference: true,
        batchApi: false,
        fineTuning: false,
        boundingBoxes: false,
      },
    };
  }

  async extract(input: ProviderExtractInput): Promise<ProviderExtractResult> {
    const start = Date.now();
    const { client, configured } = getGeminiClient();
    const model =
      input.model && ALLOWED_GEMINI_MODELS.includes(input.model)
        ? input.model
        : DEFAULT_GEMINI_MODEL;

    if (!configured || !client) {
      return {
        ok: false,
        provider: this.id,
        model,
        latency_ms: Date.now() - start,
        error_code: 'PROVIDER_UNCONFIGURED',
        error_message:
          'GEMINI_API_KEY is not configured on the server. Switch to Local Tesseract OCR or configure GEMINI_API_KEY.',
      };
    }

    const promptText = input.cropHint
      ? `Extract ONLY the visible content inside this cropped region (${input.cropHint}) of question ${input.questionId} (${input.filename}).`
      : `Extract the engineering-drawing question from image ${input.questionId} (${input.filename}). Follow the JSON schema strictly and report missing/ambiguous items honestly.`;

    try {
      const timeoutMs = Math.min(Math.max(input.timeoutMs || 30000, 3000), 90000);
      const interactionPromise = (client as any).interactions.create({
        model,
        store: false,
        system_instruction: EXTRACTION_SYSTEM_INSTRUCTION,
        input: [
          {
            type: 'text',
            text: promptText,
          },
          {
            type: 'image',
            data: input.base64Data,
            mime_type: input.mimeType,
          },
        ],
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: GEMINI_EXTRACTION_SCHEMA,
        },
      });

      const interaction = await withTimeout<any>(interactionPromise, timeoutMs, input.signal);
      const outputText: string =
        typeof interaction?.output_text === 'string' ? interaction.output_text : '';

      if (!outputText.trim()) {
        return {
          ok: false,
          provider: this.id,
          model,
          latency_ms: Date.now() - start,
          error_code: 'EMPTY_MODEL_RESPONSE',
          error_message: 'Gemini Interactions API returned empty output_text.',
        };
      }

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(outputText);
      } catch {
        return {
          ok: false,
          provider: this.id,
          model,
          latency_ms: Date.now() - start,
          error_code: 'INVALID_JSON_RESPONSE',
          error_message: 'Model output was not valid JSON.',
        };
      }

      const extraction = mapModelJsonToPayload(parsedJson);
      return {
        ok: true,
        provider: this.id,
        model,
        latency_ms: Date.now() - start,
        extraction,
      };
    } catch (err: any) {
      const msg = err?.message || String(err);
      const isTimeout = /timeout|aborted/i.test(msg);
      const isRateLimit = /429|rate limit|quota/i.test(msg);
      return {
        ok: false,
        provider: this.id,
        model,
        latency_ms: Date.now() - start,
        error_code: isTimeout ? 'TIMEOUT' : isRateLimit ? 'RATE_LIMIT' : 'PROVIDER_ERROR',
        error_message: msg.slice(0, 300),
      };
    }
  }
}

class TesseractLocalAdapter implements BatchOcrProviderAdapter {
  readonly id: BatchProviderId = 'tesseract_local';

  getCapabilities(): ProviderCapabilityMatrix {
    const trainedDataExists = fs.existsSync(path.resolve(process.cwd(), 'eng.traineddata'));
    return {
      id: this.id,
      label: 'Local Tesseract OCR (Offline)',
      description: 'Isolated local tesseract.js OCR with deterministic engineering-drawing field parsing.',
      configured: true,
      status_reason: trainedDataExists
        ? 'Ready locally using bundled eng.traineddata.'
        : 'Ready locally (language model will load on demand).',
      default_model: 'tesseract.js-eng',
      supported_models: ['tesseract.js-eng'],
      capabilities: {
        structuredJson: false,
        multiImageSingleRequest: false,
        confidenceScores: true,
        concurrentInference: true,
        batchApi: false,
        fineTuning: false,
        boundingBoxes: true,
      },
    };
  }

  async extract(input: ProviderExtractInput): Promise<ProviderExtractResult> {
    const start = Date.now();
    try {
      const timeoutMs = Math.min(Math.max(input.timeoutMs || 45000, 5000), 90000);
      const buffer = Buffer.from(input.base64Data, 'base64');

      const layoutHint = input.cropHint ? 'single_block' : 'auto';
      const ocr = await withTimeout(
        runOptimizedTesseract(buffer, {
          layoutHint,
          signal: input.signal,
        }),
        timeoutMs,
        input.signal
      );

      const extraction = parseRawTextToBatchPayload(ocr.rawText);
      extraction.ocr_diagnostics = {
        engine_version: ocr.engineVersion,
        optimizer_enabled: ocr.optimizerEnabled,
        psm_used: ocr.psmUsed,
        psm_label: ocr.psmLabel,
        oem_used: ocr.oemUsed,
        dpi_used: ocr.dpiUsed,
        confidence: ocr.confidence,
        word_count: ocr.words.length,
        candidates: ocr.candidates,
      };

      const domain = interpretStraightLineDomain(ocr.rawText);
      extraction.domain_analysis = {
        topic_detected: domain.topic_detected,
        status: domain.status,
        raw_text: domain.raw_text,
        normalized_text: domain.normalized_text,
        suspicious_tokens: domain.suspicious_tokens,
        proposed_corrections: domain.proposed_corrections,
        ambiguities: domain.ambiguities,
        clarification_prompts: domain.clarification_prompts,
        math_valid: domain.math_validation.valid,
        math_issues: domain.math_validation.issues,
        summary: domain.summary,
      };

      return {
        ok: true,
        provider: this.id,
        model: ocr.optimizerEnabled ? `tesseract.js-eng-opt-psm${ocr.psmUsed}` : 'tesseract.js-eng',
        latency_ms: Date.now() - start,
        extraction,
      };
    } catch (err: any) {
      const msg = err?.message || String(err);
      const isTimeout = /timeout|aborted/i.test(msg);
      return {
        ok: false,
        provider: this.id,
        model: 'tesseract.js-eng',
        latency_ms: Date.now() - start,
        error_code: isTimeout ? 'TIMEOUT' : 'TESSERACT_ERROR',
        error_message: msg.slice(0, 300),
      };
    }
  }
}

class ExistingScanAdapter implements BatchOcrProviderAdapter {
  readonly id: BatchProviderId = 'existing_scan_adapter';
  private readonly port: number;

  constructor(port: number) {
    this.port = port;
  }

  getCapabilities(): ProviderCapabilityMatrix {
    return {
      id: this.id,
      label: 'Single-Question OCR Engine (/api/scan-question)',
      description: 'Uses the exact same single-question OCR pipeline and solver for identical batch accuracy.',
      configured: true,
      status_reason: 'Exact parity with single-question OCR endpoint (zero modification).',
      default_model: 'legacy-scan-question',
      supported_models: ['legacy-scan-question'],
      capabilities: {
        structuredJson: true,
        multiImageSingleRequest: false,
        confidenceScores: false,
        concurrentInference: true,
        batchApi: false,
        fineTuning: false,
        boundingBoxes: false,
      },
    };
  }

  async extract(input: ProviderExtractInput): Promise<ProviderExtractResult> {
    const start = Date.now();
    try {
      const controller = new AbortController();
      const timeoutMs = Math.min(Math.max(input.timeoutMs || 35000, 3000), 90000);
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const onExternalAbort = () => controller.abort();
      input.signal?.addEventListener('abort', onExternalAbort, { once: true });

      const resp = await fetch(`http://127.0.0.1:${this.port}/api/scan-question`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: `data:${input.mimeType};base64,${input.base64Data}`,
          mimeType: input.mimeType,
        }),
        signal: controller.signal,
      }).finally(() => {
        clearTimeout(timer);
        input.signal?.removeEventListener('abort', onExternalAbort);
      });

      const data = await resp.json().catch(() => null);
      if (!resp.ok || !data || !data.success) {
        return {
          ok: false,
          provider: this.id,
          model: 'legacy-scan-question',
          latency_ms: Date.now() - start,
          error_code: 'LEGACY_SCAN_FAILED',
          error_message: data?.error || `Existing scan endpoint returned HTTP ${resp.status}`,
        };
      }

      const rawText = typeof data.rawText === 'string' ? data.rawText : '';
      const extraction = parseRawTextToBatchPayload(rawText);
      if (data.topic === 'PLANE' || data.topic === 'LINE' || data.topic === 'POINT') {
        extraction.object_type = data.topic;
      }

      // Preserve exact single-question solver output for 1:1 accuracy parity in PDF sketching
      const candidateLine = data.solution?.candidate_solutions?.[0] || null;
      extraction.single_ocr_solution = {
        topic:
          data.topic === 'PLANE' || data.topic === 'LINE' || data.topic === 'POINT'
            ? data.topic
            : undefined,
        source: typeof data.source === 'string' ? data.source : undefined,
        raw_text: rawText.trim(),
        validation_status:
          typeof data.solution?.validation_status === 'string'
            ? data.solution.validation_status
            : undefined,
        computed_line: candidateLine || null,
      };

      const domain = interpretStraightLineDomain(rawText);
      extraction.domain_analysis = {
        topic_detected: domain.topic_detected,
        status: domain.status,
        raw_text: domain.raw_text,
        normalized_text: domain.normalized_text,
        suspicious_tokens: domain.suspicious_tokens,
        proposed_corrections: domain.proposed_corrections,
        ambiguities: domain.ambiguities,
        clarification_prompts: domain.clarification_prompts,
        math_valid: domain.math_validation.valid,
        math_issues: domain.math_validation.issues,
        summary: domain.summary,
      };

      return {
        ok: true,
        provider: this.id,
        model: `legacy-${data.source || 'scan'}`,
        latency_ms: Date.now() - start,
        extraction,
      };
    } catch (err: any) {
      const msg = err?.message || String(err);
      const isTimeout = /abort|timeout/i.test(msg);
      return {
        ok: false,
        provider: this.id,
        model: 'legacy-scan-question',
        latency_ms: Date.now() - start,
        error_code: isTimeout ? 'TIMEOUT' : 'LEGACY_ADAPTER_ERROR',
        error_message: msg.slice(0, 300),
      };
    }
  }
}

class OllamaGlmOcrAdapter implements BatchOcrProviderAdapter {
  readonly id: BatchProviderId = 'ollama_glm_ocr';

  getCapabilities(): ProviderCapabilityMatrix {
    const check = parseSafeOllamaUrl();
    return {
      id: this.id,
      label: 'Self-Hosted Ollama / GLM-OCR',
      description: 'Optional local/self-hosted OCR endpoint configured via OLLAMA_BASE_URL.',
      configured: check.valid,
      status_reason: check.valid ? `Configured at ${check.baseUrl}` : `Unavailable: ${check.reason}`,
      default_model: process.env.OLLAMA_OCR_MODEL || 'glm-ocr',
      supported_models: [process.env.OLLAMA_OCR_MODEL || 'glm-ocr'],
      capabilities: {
        structuredJson: true,
        multiImageSingleRequest: false,
        confidenceScores: false,
        concurrentInference: false,
        batchApi: false,
        fineTuning: false,
        boundingBoxes: false,
      },
    };
  }

  async extract(input: ProviderExtractInput): Promise<ProviderExtractResult> {
    const start = Date.now();
    const check = parseSafeOllamaUrl();
    const model = process.env.OLLAMA_OCR_MODEL || 'glm-ocr';
    if (!check.valid || !check.baseUrl) {
      return {
        ok: false,
        provider: this.id,
        model,
        latency_ms: Date.now() - start,
        error_code: 'PROVIDER_UNCONFIGURED',
        error_message: check.reason,
      };
    }

    try {
      const controller = new AbortController();
      const timeoutMs = Math.min(Math.max(input.timeoutMs || 45000, 3000), 90000);
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const onExternalAbort = () => controller.abort();
      input.signal?.addEventListener('abort', onExternalAbort, { once: true });

      const resp = await fetch(`${check.baseUrl}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          prompt: EXTRACTION_SYSTEM_INSTRUCTION,
          images: [input.base64Data],
          stream: false,
        }),
        signal: controller.signal,
      }).finally(() => {
        clearTimeout(timer);
        input.signal?.removeEventListener('abort', onExternalAbort);
      });

      if (!resp.ok) {
        return {
          ok: false,
          provider: this.id,
          model,
          latency_ms: Date.now() - start,
          error_code: 'OLLAMA_HTTP_ERROR',
          error_message: `Ollama endpoint returned HTTP ${resp.status}.`,
        };
      }

      const data = await resp.json();
      const text = typeof data?.response === 'string' ? data.response : '';
      let extraction: BatchExtractionPayload;
      try {
        extraction = mapModelJsonToPayload(JSON.parse(text));
      } catch {
        extraction = parseRawTextToBatchPayload(text);
      }

      return {
        ok: true,
        provider: this.id,
        model,
        latency_ms: Date.now() - start,
        extraction,
      };
    } catch (err: any) {
      const msg = err?.message || String(err);
      return {
        ok: false,
        provider: this.id,
        model,
        latency_ms: Date.now() - start,
        error_code: /abort|timeout/i.test(msg) ? 'TIMEOUT' : 'OLLAMA_ERROR',
        error_message: msg.slice(0, 300),
      };
    }
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) {
      return reject(new Error('Request aborted'));
    }
    const timer = setTimeout(() => {
      reject(new Error(`Timeout after ${timeoutMs}ms`));
    }, timeoutMs);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Request aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

export function createProviderRegistry(port: number): Record<BatchProviderId, BatchOcrProviderAdapter> {
  return {
    gemini_interactions: new GeminiInteractionsAdapter(),
    tesseract_local: new TesseractLocalAdapter(),
    existing_scan_adapter: new ExistingScanAdapter(port),
    ollama_glm_ocr: new OllamaGlmOcrAdapter(),
  };
}

export interface OrchestratedExtractionOutput {
  ok: boolean;
  provider: BatchProviderId;
  secondary_provider: BatchProviderId | null;
  secondary_triggered: boolean;
  secondary_reasons: string[];
  model: string | null;
  latency_ms: number;
  extraction?: BatchExtractionPayload;
  secondary_extraction?: BatchExtractionPayload;
  field_disagreements: FieldDisagreement[];
  error_code?: string;
  error_message?: string;
}

export async function extractWithMode(
  registry: Record<BatchProviderId, BatchOcrProviderAdapter>,
  params: {
    input: ProviderExtractInput;
    primaryProvider: BatchProviderId;
    secondaryProvider: BatchProviderId | null;
    operatingMode: BatchOperatingMode;
  }
): Promise<OrchestratedExtractionOutput> {
  const primaryAdapter = registry[params.primaryProvider];
  if (!primaryAdapter) {
    return {
      ok: false,
      provider: params.primaryProvider,
      secondary_provider: null,
      secondary_triggered: false,
      secondary_reasons: [],
      model: null,
      latency_ms: 0,
      field_disagreements: [],
      error_code: 'UNKNOWN_PROVIDER',
      error_message: `Unsupported provider: ${params.primaryProvider}`,
    };
  }

  const primaryRes = await primaryAdapter.extract(params.input);
  if (!primaryRes.ok || !primaryRes.extraction) {
    return {
      ok: false,
      provider: params.primaryProvider,
      secondary_provider: null,
      secondary_triggered: false,
      secondary_reasons: [],
      model: primaryRes.model,
      latency_ms: primaryRes.latency_ms,
      field_disagreements: [],
      error_code: primaryRes.error_code,
      error_message: primaryRes.error_message,
    };
  }

  let secondaryTriggered = false;
  let secondaryReasons: string[] = [];
  let secondaryUsed: BatchProviderId | null = null;
  let secondaryExtraction: BatchExtractionPayload | undefined;
  let disagreements: FieldDisagreement[] = [];
  let totalLatency = primaryRes.latency_ms;

  if (
    params.operatingMode === 'accuracy' &&
    params.secondaryProvider &&
    params.secondaryProvider !== params.primaryProvider
  ) {
    const secondaryAdapter = registry[params.secondaryProvider];
    const check = runEngineeringChecks(primaryRes.extraction);
    const probeRecord: any = {
      extraction: primaryRes.extraction,
      validation: { engineering_checks: check.checks },
    };
    const trigger = shouldTriggerSelectiveVerification(probeRecord);

    if (trigger.needed && secondaryAdapter && secondaryAdapter.getCapabilities().configured) {
      secondaryTriggered = true;
      secondaryReasons = trigger.reasons;
      secondaryUsed = params.secondaryProvider;
      const secondaryRes = await secondaryAdapter.extract(params.input);
      totalLatency += secondaryRes.latency_ms;
      if (secondaryRes.ok && secondaryRes.extraction) {
        secondaryExtraction = secondaryRes.extraction;
        disagreements = compareExtractions(
          params.primaryProvider,
          primaryRes.extraction,
          params.secondaryProvider,
          secondaryRes.extraction
        );
      } else {
        secondaryReasons.push(
          `Secondary verification (${params.secondaryProvider}) failed: ${secondaryRes.error_message || secondaryRes.error_code}`
        );
      }
    } else if (trigger.needed && secondaryAdapter && !secondaryAdapter.getCapabilities().configured) {
      secondaryReasons = [
        ...trigger.reasons,
        `Secondary provider ${params.secondaryProvider} is not configured; flagged for manual review.`,
      ];
    }
  }

  return {
    ok: true,
    provider: params.primaryProvider,
    secondary_provider: secondaryUsed,
    secondary_triggered: secondaryTriggered,
    secondary_reasons: secondaryReasons,
    model: primaryRes.model,
    latency_ms: totalLatency,
    extraction: primaryRes.extraction,
    secondary_extraction: secondaryExtraction,
    field_disagreements: disagreements,
  };
}
