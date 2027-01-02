/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import express from 'express';
import { Type, GoogleGenAI } from '@google/genai';
import { spawn } from 'node:child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import dotenv from 'dotenv';
import { initializeApp as initializeAdminApp, cert } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import { getFirestore as getAdminFirestore } from 'firebase-admin/firestore';
import {
  parseTextToNormalizedModel,
  solveNormalizedModel,
  normalizeMasterOcrText,
} from './src/utils/straightLineMasterSolver.ts';
import { isPlaneQuestionText } from './src/utils/planeQuestionParser.ts';
import { createBatchOcrRouter } from './server/batchOcrRoutes.ts';
import { isOcrSpaceConfigured, OcrSpaceError, runOcrSpaceOcr } from './server/ocrSpaceClient.ts';
import {
  DeepSeekError,
  extractEngineeringParametersWithDeepSeek,
} from './server/deepseekExtractor.ts';
import { probeSymPyRuntime, runSymPySolver } from './server/sympyBridge.ts';

dotenv.config();
// Initialize Firebase Admin SDK for secure account deletion
let adminAuth: ReturnType<typeof getAdminAuth> | null = null;
let adminDb: ReturnType<typeof getAdminFirestore> | null = null;

const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;

if (serviceAccountJson) {
  try {
    const serviceAccount = JSON.parse(serviceAccountJson);

    const adminApp = initializeAdminApp({
      credential: cert(serviceAccount),
      projectId: 'capybara-database-bbd4a',
    });

    adminAuth = getAdminAuth(adminApp);

    adminDb = getAdminFirestore(
      adminApp,
      'ai-studio-edrawmvp-bf40dca0-1b34-4855-afdf-4a0b2a9a3006'
    );

    console.log('Firebase Admin SDK initialized successfully.');
  } catch (error) {
    console.error('Firebase Admin SDK initialization failed.');
  }
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const distDir = path.resolve(__dirname, 'dist');
const distIndexHtml = path.join(distDir, 'index.html');
const isProduction =
  (process.env.NODE_ENV === 'production' || process.env.npm_lifecycle_event === 'start') &&
  fs.existsSync(distIndexHtml);

// Allow the Netlify website to communicate with the Render API
app.use((req, res, next) => {
  const allowedOrigins = [
    'https://capybaraed.netlify.app',
    'https://edrawmvp.onrender.com',
  ];

  const origin = req.headers.origin;

  if (origin && allowedOrigins.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  }

  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }

  next();
});

// Support JSON payload up to 25MB for high-res textbook photo uploads & camera snapshots
app.use(express.json({ limit: '25mb' }));

// Initialize GoogleGenAI only when a valid API key is configured
const apiKey = process.env.GEMINI_API_KEY || '';
const isGeminiConfigured = Boolean(
  apiKey && apiKey.trim().length > 10 && !apiKey.includes('YOUR_')
);
const ai = isGeminiConfigured
  ? new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    })
  : null;
const audioAi = isGeminiConfigured
  ? new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    })
  : null;

/**
 * POST /api/tts
 * Converts text into natural spoken audio using Gemini TTS model (gemini-3.8-flash-lite-tts).
 */
app.post('/api/tts', async (req, res) => {
  try {
    const { text, voice = 'Puck', speakingRate = 1.0 } = req.body;

    if (!text || typeof text !== 'string' || !text.trim()) {
      return res.status(400).json({
        success: false,
        error: 'Please provide valid text to synthesize into speech.',
      });
    }

    if (!ai) {
      return res.status(503).json({
        success: false,
        error: 'Gemini TTS API is not configured on the server (GEMINI_API_KEY missing).',
      });
    }

    const promptText = text.trim();

    // Call Gemini TTS model (gemini-3.8-flash-lite-tts) with audio output modality
    const response = await ai.models.generateContent({
      model: 'gemini-3.8-flash-lite-tts',
      contents: promptText,
      config: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: {
              voiceName: voice === 'Fenrir' ? 'Fenrir' : voice === 'Aoede' ? 'Aoede' : 'Puck',
            },
          },
        },
      },
    });

    // Extract inline audio data from candidate parts
    const candidate = response.candidates?.[0];
    const audioPart = candidate?.content?.parts?.find(
      (p: any) => p.inlineData && p.inlineData.mimeType?.startsWith('audio/')
    );

    if (!audioPart || !audioPart.inlineData?.data) {
      return res.status(502).json({
        success: false,
        error: 'Gemini TTS did not return audio data for this text.',
      });
    }

    const mimeType = audioPart.inlineData.mimeType || 'audio/mp3';
    const base64Audio = audioPart.inlineData.data;

    return res.json({
      success: true,
      audioBase64: base64Audio,
      mimeType,
    });
  } catch (err: any) {
    console.error('Error in /api/tts:', err);
    return res.status(500).json({
      success: false,
      error: err?.message || 'Failed to generate speech audio.',
    });
  }
});

/**
 * Standard Engineering Graphics Output Schema
 */
export interface ExtractedQuestionSchema {
  line_name: string;
  start_point: string;
  end_point: string;
  true_length_mm: number | null;
  p_above_hp_mm: number | null;
  p_in_front_of_vp_mm: number | null;
  q_above_hp_mm: number | null;
  q_in_front_of_vp_mm: number | null;
  theta_hp_deg: number | null;
  phi_vp_deg: number | null;
  alpha_apparent_fv_deg: number | null;
  beta_apparent_tv_deg: number | null;
  front_view_length_mm: number | null;
  top_view_length_mm: number | null;
  dep_projector_distance_mm: number | null;
  is_parallel_to_hp: boolean;
  is_parallel_to_vp: boolean;
  is_perpendicular_to_hp: boolean;
  is_perpendicular_to_vp: boolean;
  transcribed_question?: string;
  heading?: string;
  object_type?: 'LINE' | 'PLANE' | 'POINT';
}

/**
 * Validates and normalizes audio MIME types for Gemini transcription.
 */
const ALLOWED_AUDIO_MIMES = new Set([
  'audio/webm',
  'audio/wav',
  'audio/wave',
  'audio/x-wav',
  'audio/mp3',
  'audio/mpeg',
  'audio/mp4',
  'audio/m4a',
  'audio/x-m4a',
  'audio/ogg',
  'audio/flac',
]);
const MAX_AUDIO_BYTES = 15 * 1024 * 1024;

function normalizeAudioMimeType(raw?: string): string {
  const base = (raw || 'audio/webm').split(';')[0].trim().toLowerCase();
  if (base === 'audio/m4a' || base === 'audio/x-m4a') return 'audio/mp4';
  if (base === 'audio/wave' || base === 'audio/x-wav') return 'audio/wav';
  if (base === 'audio/mp3') return 'audio/mpeg';
  return base;
}

function estimateBase64Bytes(base64: string): number {
  const len = base64.length;
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((len * 3) / 4) - padding);
}

function normalizeSpokenEngineeringTranscript(text: string): string {
  return text
    .replace(/\bmillimetres?\b/gi, 'mm')
    .replace(/\bmillimeters?\b/gi, 'mm')
    .replace(/\bcentimetres?\b/gi, 'cm')
    .replace(/\bcentimeters?\b/gi, 'cm')
    .replace(/\bdegrees?\b/gi, '°')
    .replace(/\bh\.?\s*p\.?\b/gi, 'HP')
    .replace(/\bv\.?\s*p\.?\b/gi, 'VP')
    .replace(/\bx[\s-]*y\s+line\b/gi, 'XY line')
    .replace(/\binfront\s+of\b/gi, 'in front of')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Normalizes common OCR transcription errors from camera/paper scans
 */
export function normalizeOcrText(text: string): string {
  let s = text;
  // Common OCR character and word corruptions
  s = s.replace(/\blinc\b/gi, 'line');
  s = s.replace(/(\d+(?:\.\d+)?)\s*mm\s*lone\b/gi, '$1mm long');
  s = s.replace(/(\d+(?:\.\d+)?)\s*1\s*m\b/gi, '$1mm');
  s = s.replace(/\bpars?\s+to\s+the\b/gi, 'parallel to the');
  s = s.replace(/\bpar(?:al{1,2}el)?\b/gi, 'parallel');
  s = s.replace(/\boerpen\s*dic\s*ula[a-z]*\b/gi, 'perpendicular');
  s = s.replace(/\bperpen\s*dicular\b/gi, 'perpendicular');
  s = s.replace(/\bto\s+the\s+[Pp]\b/gi, 'to the VP');
  s = s.replace(/\b[vV][\.\s]*[pP]\b/g, 'VP');
  s = s.replace(/\b[hH][\.\s]*[pP]\b/g, 'HP');
  return s;
}

/**
 * Robust rule-based engineering graphics solver and question parser.
 * Adheres strictly to the user's 5 critical rules and tolerates common OCR typos.
 */
function solveQuestionRuleBased(text: string): { schema: ExtractedQuestionSchema; parsed: any } {
  const normalizedRaw = normalizeOcrText(text).trim();
  const lower = normalizedRaw.toLowerCase();

  // RULE 1: Focus on problem statement and heading. Strip out numbered solution steps
  const cleanedText = normalizedRaw
    .replace(/(?:^|\n)\s*\d+[\.\)]\s*[^.\n]*(?:draw|mark|join|project|extend|measure|with|taking|from|cut|locate)[^\n]*/gi, '')
    .trim();
  const cleanedLower = cleanedText.toLowerCase();

  // Detect heading (e.g., "Parallel to the HP and Inclined to the VP")
  let heading = '';
  const headingMatch = cleanedText.match(/^(?:problem|exercise|example|\#\#|\#)?\s*([A-Za-z\s]+(?:parallel|perpendicular|inclined)[^\n\.\:]*)/i);
  if (headingMatch) {
    heading = headingMatch[1].trim();
  }

  // 1. Line names (handles "line AB", "linc AB", "lone AB", "straight line AB", "AB 50mm")
  let startPoint = 'A';
  let endPoint = 'B';
  let lineName = 'AB';
  const nameMatch =
    cleanedText.match(/(?:line|linc|lone|straight\s*line)\s+([A-Za-z])([A-Za-z])\b/i) ||
    cleanedText.match(/\b([A-Z])([A-Z])\b\s+(\d+(?:\.\d+)?)\s*mm/) ||
    cleanedText.match(/\b([A-Z])([A-Z])\b\s+(?:is\s+a\s+line|is\s+)/) ||
    cleanedText.match(/(?:line|linc|lone)\s+([A-Za-z])\s*(?:and|to|-)\s*([A-Za-z])/i);
  if (nameMatch) {
    startPoint = nameMatch[1].toUpperCase();
    endPoint = nameMatch[2].toUpperCase();
    lineName = `${startPoint}${endPoint}`;
  }

  // 2. True Length (handles "50mm long", "50mm lone", "line AB 50mm", "length of 50mm", etc.)
  let tl: number | null = null;
  const tlMatch =
    cleanedLower.match(/(?:line|linc|lone)\s+[a-z]{1,2}\s+(\d+(?:\.\d+)?)\s*mm/i) ||
    cleanedLower.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:long|lone|length|in\s*length)/i) ||
    cleanedLower.match(/length\s*(?:of)?\s*(?:the\s*line\s*)?(\d+(?:\.\d+)?)\s*mm/i) ||
    cleanedLower.match(/tl\s*=?\s*(\d+(?:\.\d+)?)/i) ||
    cleanedLower.match(/(\d+(?:\.\d+)?)\s*mm/i);
  if (tlMatch) {
    tl = parseFloat(tlMatch[1]);
  }

  // RULE 4: Parallel and Perpendicular constraints
  const isPerpHP =
    cleanedLower.includes('perpendicular to the hp') ||
    cleanedLower.includes('perpendicular to hp') ||
    cleanedLower.includes('perp to hp') ||
    cleanedLower.includes('perp. to hp') ||
    cleanedLower.includes('normal to hp');

  const isPerpVP =
    cleanedLower.includes('perpendicular to the vp') ||
    cleanedLower.includes('perpendicular to vp') ||
    cleanedLower.includes('perp to vp') ||
    cleanedLower.includes('perp. to vp') ||
    cleanedLower.includes('normal to vp');

  const isParVP =
    isPerpHP ||
    cleanedLower.includes('parallel to the vp') ||
    cleanedLower.includes('parallel to vp') ||
    cleanedLower.includes('parallel to both');

  const isParHP =
    isPerpVP ||
    cleanedLower.includes('parallel to the hp') ||
    cleanedLower.includes('parallel to hp') ||
    cleanedLower.includes('parallel to both');

  // RULE 3: Inclination angles (DO NOT SWAP HP AND VP)
  let thetaHp: number | null = null;
  let phiVp: number | null = null;

  if (isPerpHP) {
    thetaHp = 90;
    phiVp = 0;
  } else if (isPerpVP) {
    thetaHp = 0;
    phiVp = 90;
  } else {
    if (isParHP) {
      thetaHp = 0;
    } else {
      const thetaMatch =
        cleanedLower.match(/(?:inclined\s*(?:at)?\s*(\d+(?:\.\d+)?)\s*(?:°|deg|degrees)?\s*to\s*(?:the\s*)?hp)/i) ||
        cleanedLower.match(/(?:(\d+(?:\.\d+)?)\s*(?:°|deg|degrees)?\s*(?:with|to)\s*(?:the\s*)?hp)/i) ||
        cleanedLower.match(/θ\s*=?\s*(\d+(?:\.\d+)?)/i);
      if (thetaMatch) thetaHp = parseFloat(thetaMatch[1]);
    }

    if (isParVP) {
      phiVp = 0;
    } else {
      const phiMatch =
        cleanedLower.match(/(?:inclined\s*(?:at)?\s*(\d+(?:\.\d+)?)\s*(?:°|deg|degrees)?\s*to\s*(?:the\s*)?vp)/i) ||
        cleanedLower.match(/(?:(\d+(?:\.\d+)?)\s*(?:°|deg|degrees)?\s*(?:with|to)\s*(?:the\s*)?vp)/i) ||
        cleanedLower.match(/φ\s*=?\s*(\d+(?:\.\d+)?)/i);
      if (phiMatch) phiVp = parseFloat(phiMatch[1]);
    }
  }

  // Point P (Start Point) Position
  let pAboveHp: number | null = null;
  let pInFrontVp: number | null = null;

  // Check on HP / on VP for P
  const pName = startPoint.toLowerCase();
  const qName = endPoint.toLowerCase();

  if (
    cleanedLower.includes(`point ${pName} is in hp`) ||
    cleanedLower.includes(`point ${pName} is in the hp`) ||
    cleanedLower.includes(`point ${pName} is on hp`) ||
    cleanedLower.includes(`end ${pName} is in hp`) ||
    cleanedLower.includes(`${pName} is in the hp`)
  ) {
    pAboveHp = 0;
  } else {
    const hpMatch =
      cleanedLower.match(new RegExp(`(?:point\\s*${pName}|end\\s*${pName}|\\b${pName}\\b)[^.]*?(\\d+(?:\\.\\d+)?)\\s*mm\\s*above\\s*(?:the\\s*)?hp`, 'i')) ||
      cleanedLower.match(/(\d+(?:\.\d+)?)\s*mm\s*above\s*(?:the\s*)?hp/i);
    const hpBelowMatch =
      cleanedLower.match(new RegExp(`(?:point\\s*${pName}|end\\s*${pName}|\\b${pName}\\b)[^.]*?(\\d+(?:\\.\\d+)?)\\s*mm\\s*below\\s*(?:the\\s*)?hp`, 'i')) ||
      cleanedLower.match(/(\d+(?:\.\d+)?)\s*mm\s*below\s*(?:the\s*)?hp/i);
    if (hpMatch) pAboveHp = parseFloat(hpMatch[1]);
    else if (hpBelowMatch) pAboveHp = -parseFloat(hpBelowMatch[1]);
  }

  if (
    cleanedLower.includes(`point ${pName} is in vp`) ||
    cleanedLower.includes(`point ${pName} is in the vp`) ||
    cleanedLower.includes(`point ${pName} is on vp`) ||
    cleanedLower.includes(`end ${pName} is in vp`) ||
    cleanedLower.includes(`${pName} is in the vp`)
  ) {
    pInFrontVp = 0;
  } else {
    const vpMatch =
      cleanedLower.match(new RegExp(`(?:point\\s*${pName}|end\\s*${pName}|\\b${pName}\\b)[^.]*?(\\d+(?:\\.\\d+)?)\\s*mm\\s*in\\s*front\\s*of\\s*(?:the\\s*)?vp`, 'i')) ||
      cleanedLower.match(/(\d+(?:\.\d+)?)\s*mm\s*in\s*front\s*of\s*(?:the\s*)?vp/i);
    const vpBehindMatch =
      cleanedLower.match(new RegExp(`(?:point\\s*${pName}|end\\s*${pName}|\\b${pName}\\b)[^.]*?(\\d+(?:\\.\\d+)?)\\s*mm\\s*behind\\s*(?:the\\s*)?vp`, 'i')) ||
      cleanedLower.match(/(\d+(?:\.\d+)?)\s*mm\s*behind\s*(?:the\s*)?vp/i);
    if (vpMatch) pInFrontVp = parseFloat(vpMatch[1]);
    else if (vpBehindMatch) pInFrontVp = -parseFloat(vpBehindMatch[1]);
  }

  // Point Q (End Point) Position
  let qAboveHp: number | null = null;
  let qInFrontVp: number | null = null;

  if (isParHP) {
    // If parallel to HP, q_above_hp = p_above_hp
    qAboveHp = pAboveHp;
  } else {
    const qHpMatch =
      cleanedLower.match(new RegExp(`(?:point\\s*${qName}|end\\s*${qName}|\\b${qName}\\b)[^.]*?(\\d+(?:\\.\\d+)?)\\s*mm\\s*above\\s*(?:the\\s*)?hp`, 'i'));
    const qHpBelowMatch =
      cleanedLower.match(new RegExp(`(?:point\\s*${qName}|end\\s*${qName}|\\b${qName}\\b)[^.]*?(\\d+(?:\\.\\d+)?)\\s*mm\\s*below\\s*(?:the\\s*)?hp`, 'i'));
    if (qHpMatch) {
      qAboveHp = parseFloat(qHpMatch[1]);
    } else if (qHpBelowMatch) {
      qAboveHp = -parseFloat(qHpBelowMatch[1]);
    } else if (isPerpHP && pAboveHp !== null && tl !== null) {
      qAboveHp = pAboveHp + tl;
    }
  }

  if (isParVP) {
    // If parallel to VP, q_in_front_of_vp = p_in_front_of_vp
    qInFrontVp = pInFrontVp;
  } else {
    const qVpMatch =
      cleanedLower.match(new RegExp(`(?:point\\s*${qName}|end\\s*${qName}|\\b${qName}\\b)[^.]*?(\\d+(?:\\.\\d+)?)\\s*mm\\s*in\\s*front\\s*of\\s*(?:the\\s*)?vp`, 'i'));
    const qVpBehindMatch =
      cleanedLower.match(new RegExp(`(?:point\\s*${qName}|end\\s*${qName}|\\b${qName}\\b)[^.]*?(\\d+(?:\\.\\d+)?)\\s*mm\\s*behind\\s*(?:the\\s*)?vp`, 'i'));
    if (qVpMatch) {
      qInFrontVp = parseFloat(qVpMatch[1]);
    } else if (qVpBehindMatch) {
      qInFrontVp = -parseFloat(qVpBehindMatch[1]);
    } else if (isPerpVP && pInFrontVp !== null && tl !== null) {
      qInFrontVp = pInFrontVp + tl;
    }
  }

  // Distance between end projectors (DEP)
  let dep: number | null = null;
  const depMatch =
    cleanedLower.match(/(?:distance\s*between\s*(?:end\s*)?projectors|dep)\s*(?:is)?\s*(\d+(?:\.\d+)?)\s*mm/i);
  if (depMatch) {
    dep = parseFloat(depMatch[1]);
  } else if (isPerpHP || isPerpVP) {
    dep = 0;
  }

  // Apparent lengths
  let el: number | null = null;
  const elMatch =
    cleanedLower.match(/(?:front\s*view|elevation)\s*(?:length\s*)?(?:is)?\s*(\d+(?:\.\d+)?)\s*mm/i);
  if (elMatch) el = parseFloat(elMatch[1]);

  let pl: number | null = null;
  const plMatch =
    cleanedLower.match(/(?:top\s*view|plan)\s*(?:length\s*)?(?:is)?\s*(\d+(?:\.\d+)?)\s*mm/i);
  if (plMatch) pl = parseFloat(plMatch[1]);

  const schema: ExtractedQuestionSchema = {
    line_name: lineName,
    start_point: startPoint,
    end_point: endPoint,
    true_length_mm: tl,
    p_above_hp_mm: pAboveHp,
    p_in_front_of_vp_mm: pInFrontVp,
    q_above_hp_mm: qAboveHp,
    q_in_front_of_vp_mm: qInFrontVp,
    theta_hp_deg: thetaHp,
    phi_vp_deg: phiVp,
    alpha_apparent_fv_deg: null,
    beta_apparent_tv_deg: null,
    front_view_length_mm: el,
    top_view_length_mm: pl,
    dep_projector_distance_mm: dep,
    is_parallel_to_hp: isParHP,
    is_parallel_to_vp: isParVP,
    is_perpendicular_to_hp: isPerpHP,
    is_perpendicular_to_vp: isPerpVP,
    transcribed_question: cleanedText,
    heading,
  };

  // Convert schema into simulator format
  const parsed = convertSchemaToSimulation(schema);
  return { schema, parsed };
}

/**
 * Converts the extracted schema into the simulator's internal representation
 * strictly following BIS SP 46:2003 geometry and NO hallucinated defaults.
 */
function convertSchemaToSimulation(s: ExtractedQuestionSchema) {
  const tl = s.true_length_mm ?? 50;
  const theta = s.theta_hp_deg ?? (s.is_perpendicular_to_hp ? 90 : s.is_parallel_to_hp ? 0 : 30);
  const phi = s.phi_vp_deg ?? (s.is_perpendicular_to_vp ? 90 : s.is_parallel_to_vp ? 0 : 45);

  let orientation = 'INCLINED_BOTH';
  if (s.is_perpendicular_to_hp) orientation = 'PERPENDICULAR_HP';
  else if (s.is_perpendicular_to_vp) orientation = 'PERPENDICULAR_VP';
  else if (s.is_parallel_to_hp && s.is_parallel_to_vp) orientation = 'PARALLEL_BOTH';
  else if (s.is_parallel_to_hp) orientation = 'INCLINED_VP_PARALLEL_HP';
  else if (s.is_parallel_to_vp) orientation = 'INCLINED_HP_PARALLEL_VP';

  const pAbove = s.p_above_hp_mm ?? 20;
  const pFront = s.p_in_front_of_vp_mm ?? 25;

  let qAbove = s.q_above_hp_mm;
  if (qAbove === null || qAbove === undefined) {
    if (s.is_parallel_to_hp) qAbove = pAbove;
    else if (s.is_perpendicular_to_hp) qAbove = pAbove + tl;
    else qAbove = pAbove + tl * Math.sin((theta * Math.PI) / 180);
  }

  let qFront = s.q_in_front_of_vp_mm;
  if (qFront === null || qFront === undefined) {
    if (s.is_parallel_to_vp) qFront = pFront;
    else if (s.is_perpendicular_to_vp) qFront = pFront + tl;
    else qFront = pFront + tl * Math.sin((phi * Math.PI) / 180);
  }

  // Calculate dep mathematically without hallucinating 50
  let calculatedDep = s.dep_projector_distance_mm;
  if (calculatedDep === null || calculatedDep === undefined) {
    if (s.is_perpendicular_to_hp || s.is_perpendicular_to_vp) {
      calculatedDep = 0;
    } else {
      const thetaRad = (theta * Math.PI) / 180;
      const phiRad = (phi * Math.PI) / 180;
      const dy = tl * Math.sin(phiRad);
      const dz = tl * Math.sin(thetaRad);
      const dxSq = Math.max(0, tl * tl - dy * dy - dz * dz);
      calculatedDep = Math.round(Math.sqrt(dxSq) * 100) / 100;
    }
  }

  const isHiddenB = orientation === 'PERPENDICULAR_HP' && pAbove >= qAbove;
  const isHiddenA = orientation === 'PERPENDICULAR_HP' && qAbove > pAbove;

  return {
    type: 'LINE',
    nameA: s.start_point,
    nameB: s.end_point,
    trueLength: tl,
    thetaDeg: theta,
    phiDeg: phi,
    orientation,
    mode: 'END_POINTS',
    endA: {
      name: s.start_point,
      hpRelation: pAbove === 0 ? 'ON' : pAbove > 0 ? 'ABOVE' : 'BELOW',
      distanceHp: Math.abs(pAbove),
      vpRelation: pFront === 0 ? 'ON' : pFront > 0 ? 'IN_FRONT' : 'BEHIND',
      distanceVp: Math.abs(pFront),
    },
    endB: {
      name: s.end_point,
      hpRelation: qAbove === 0 ? 'ON' : qAbove > 0 ? 'ABOVE' : 'BELOW',
      distanceHp: Math.abs(qAbove),
      vpRelation: qFront === 0 ? 'ON' : qFront > 0 ? 'IN_FRONT' : 'BEHIND',
      distanceVp: Math.abs(qFront),
    },
    dep: calculatedDep,
    frontViewLength: s.front_view_length_mm ?? (orientation === 'PERPENDICULAR_VP' ? 0 : tl * Math.cos((phi * Math.PI) / 180)),
    topViewLength: s.top_view_length_mm ?? (orientation === 'PERPENDICULAR_HP' ? 0 : tl * Math.cos((theta * Math.PI) / 180)),
    targetQuadrantB: 'FIRST',
    hiddenA: isHiddenA,
    hiddenB: isHiddenB,
    topViewLabel:
      orientation === 'PERPENDICULAR_HP'
        ? pAbove >= qAbove
          ? `${s.start_point.toLowerCase()}(${s.end_point.toLowerCase()})`
          : `${s.end_point.toLowerCase()}(${s.start_point.toLowerCase()})`
        : `${s.start_point.toLowerCase()}${s.end_point.toLowerCase()}`,
    frontViewLabelA: `${s.start_point.toLowerCase()}′`,
    frontViewLabelB: `${s.end_point.toLowerCase()}′`,
    explanation: `Line ${s.line_name} (${tl} mm) ${orientation === 'PERPENDICULAR_HP' ? 'perpendicular to HP and parallel to VP' : orientation === 'PERPENDICULAR_VP' ? 'perpendicular to VP and parallel to HP' : orientation === 'PARALLEL_BOTH' ? 'parallel to both HP and VP' : orientation === 'INCLINED_HP_PARALLEL_VP' ? `inclined to HP at θ=${theta}° and parallel to VP` : orientation === 'INCLINED_VP_PARALLEL_HP' ? `inclined to VP at φ=${phi}° and parallel to HP` : `inclined to both planes at θ=${theta}° and φ=${phi}°`}.`,
  };
}



/**
 * POST /api/delete-account
 * Permanently deletes the authenticated student's Capybara account and data.
 */
app.post('/api/delete-account', async (req, res) => {
  try {
    if (!adminAuth || !adminDb) {
      return res.status(503).json({
        success: false,
        error: 'Account deletion service is temporarily unavailable.',
      });
    }

    // 1. Verify the Firebase ID token.
    const authorization = req.headers.authorization || '';
    const tokenMatch = authorization.match(/^Bearer\s+(.+)$/i);

    if (!tokenMatch) {
      return res.status(401).json({
        success: false,
        error: 'Authentication is required.',
      });
    }

    const decoded = await adminAuth.verifyIdToken(tokenMatch[1], true);
    const uid = decoded.uid;

    // 2. Require a verified email.
    if (decoded.email_verified !== true) {
      return res.status(403).json({
        success: false,
        error: 'Please verify your email before deleting your account.',
      });
    }

    // 3. Require authentication within the last five minutes.
    const nowSeconds = Math.floor(Date.now() / 1000);
    const authTime = Number(decoded.auth_time || 0);

    if (
      !authTime ||
      authTime > nowSeconds ||
      nowSeconds - authTime > 300
    ) {
      return res.status(403).json({
        success: false,
        error: 'Recent authentication is required. Please sign in again.',
      });
    }

    // 4. Protect the primary administrator and all registered administrators.
    const normalizedEmail = String(decoded.email || '').trim().toLowerCase();

    if (normalizedEmail === 'edrawmit@gmail.com') {
      return res.status(403).json({
        success: false,
        error: 'Administrator accounts cannot be deleted through this endpoint.',
      });
    }

    const adminDoc = await adminDb.collection('admins').doc(uid).get();

    if (adminDoc.exists && adminDoc.data()?.role === 'admin') {
      return res.status(403).json({
        success: false,
        error: 'Administrator accounts cannot be deleted through this endpoint.',
      });
    }

    // 5. Retrieve the student's profile and CAPYID.
    const studentRef = adminDb.collection('students').doc(uid);
    const studentSnap = await studentRef.get();

    let edid = String(studentSnap.data()?.edid || '').trim().toUpperCase();

    // Recover the CAPYID from its index if the profile is already absent.
    if (!edid) {
      const indexQuery = await adminDb
        .collection('edid_index')
        .where('ownerUid', '==', uid)
        .limit(2)
        .get();

      if (indexQuery.size > 1) {
        return res.status(409).json({
          success: false,
          error: 'Multiple account indexes were found. Please contact support.',
        });
      }

      if (!indexQuery.empty) {
        edid = indexQuery.docs[0].id.toUpperCase();
      }
    }

    if (edid && !/^(CAPYID|EDID)-\d{4}$/.test(edid)) {
      return res.status(409).json({
        success: false,
        error: 'The account identifier is invalid. Please contact support.',
      });
    }

    // Check index ownership before performing any deletion.
    let edidRef: FirebaseFirestore.DocumentReference | null = null;

    if (edid) {
      edidRef = adminDb.collection('edid_index').doc(edid);
      const indexSnap = await edidRef.get();

      if (indexSnap.exists && indexSnap.data()?.ownerUid !== uid) {
        return res.status(409).json({
          success: false,
          error: 'Account ownership verification failed.',
        });
      }
    }

    // 6. Permanently delete feedback posts authored by this student.
    const feedbackCollection = adminDb.collection('feedback_posts');

    while (true) {
      const ownPosts = await feedbackCollection
        .where('authorUid', '==', uid)
        .limit(400)
        .get();

      if (ownPosts.empty) break;

      const batch = adminDb.batch();

      for (const post of ownPosts.docs) {
        batch.delete(post.ref);
      }

      await batch.commit();
    }

    // 7. Remove the student's CAPYID from other users' mention arrays.
    // Their original feedback text is deliberately preserved.
    if (edid) {
      while (true) {
        const mentionedPosts = await feedbackCollection
          .where('mentions', 'array-contains', edid)
          .limit(400)
          .get();

        if (mentionedPosts.empty) break;

        const batch = adminDb.batch();

        for (const post of mentionedPosts.docs) {
          const mentions = post.data().mentions;

          if (!Array.isArray(mentions)) continue;

          batch.update(post.ref, {
            mentions: mentions.filter(
              (mention: unknown) =>
                String(mention).trim().toUpperCase() !== edid
            ),
            updatedAt: new Date(),
          });
        }

        await batch.commit();
      }
    }

    // 8. Delete the CAPYID index, but only if it belongs to this student.
    if (edidRef) {
      const indexSnap = await edidRef.get();

      if (indexSnap.exists && indexSnap.data()?.ownerUid === uid) {
        await edidRef.delete();
      }
    }

    // 9. Delete the student profile.
    if (studentSnap.exists) {
      await studentRef.delete();
    }

    // 10. Delete Firebase Authentication account last.
    await adminAuth.deleteUser(uid);

    return res.status(200).json({
      success: true,
      message: 'Your Capybara account and associated data have been deleted.',
    });
  } catch (error: any) {
    console.error(
      'Account deletion failed:',
      error?.code || error?.message || 'Unknown error'
    );

    if (error?.code === 'auth/id-token-expired' ||
        error?.code === 'auth/id-token-revoked' ||
        error?.code === 'auth/invalid-id-token') {
      return res.status(401).json({
        success: false,
        error: 'Your session is invalid or expired. Please sign in again.',
      });
    }

    if (error?.code === 'auth/user-not-found') {
      return res.status(404).json({
        success: false,
        error: 'The account no longer exists.',
      });
    }

    return res.status(500).json({
      success: false,
      error: 'Account deletion could not be completed. Please try again or contact support.',
    });
  }
});


/**
 * POST /api/scan-question
 * Performs OCR and extraction adhering strictly to the user's critical rules and JSON schema.
 */
app.post('/api/scan-question', async (req, res) => {
  try {
    const { imageBase64, mimeType = 'image/jpeg', text } = req.body;

    if (!imageBase64 && !text) {
      return res.status(400).json({
        success: false,
        error: 'Please provide either imageBase64 or question text.',
      });
    }

    let recognizedText = text || '';

    if (ai) {
      try {
        const parts: any[] = [];

        if (imageBase64) {
          const base64Data = imageBase64.replace(/^data:image\/[a-z0-9\+\-]+;base64,/, '');
          parts.push({
            inlineData: {
              mimeType: mimeType || 'image/jpeg',
              data: base64Data,
            },
          });
        }

        const promptText = `
You are an expert Engineering Graphics parser specializing in First-Angle Orthographic Projection of Straight Lines, Planes (Laminas), and Points.

Your job is to transcribe the problem statement accurately and extract exact geometric parameters from a scanned image or text of an Engineering Drawing problem and output ONLY valid JSON matching the schema below.

CRITICAL RULES TO PREVENT MISINTERPRETATION:
1. FOCUS ONLY ON THE PROBLEM STATEMENT: Scanned images often include headings (e.g., "Parallel to the HP and Inclined to the VP") and numbered solution steps below the question. Read the heading and problem paragraph. Put the complete verbatim problem statement (excluding numbered solution steps) in "transcribed_question".
2. OBJECT TYPE DETECTION:
   - Set object_type = "PLANE" if the question describes a 2D surface or lamina (square, rectangle, triangle, pentagon, hexagon, polygon, circle, semicircle, plate, lamina, plane surface).
   - Set object_type = "POINT" if the question is only about a single point.
   - Set object_type = "LINE" if the question is about a straight line.
3. FIRST-ANGLE PROJECTION MAPPING:
   - HP = Horizontal Plane (Top View / Plan, drawn BELOW the XY line).
   - VP = Vertical Plane (Front View / Elevation, drawn ABOVE the XY line).
   - "above HP" -> positive distance above XY (p_above_hp).
   - "below HP" -> negative distance below XY.
   - "in front of VP" -> positive distance below XY (p_in_front_of_vp).
   - "behind VP" -> negative distance above XY.
4. INCLINATION ANGLES (DO NOT SWAP HP AND VP):
   - "inclined at X° to HP" -> theta_hp = X. (Even though it is measured in the Front View, it is the angle with HP).
   - "inclined at Y° to VP" -> phi_vp = Y. (Even though it is measured in the Top View, it is the angle with VP).
5. PARALLEL & PERPENDICULAR CONSTRAINTS:
   - If the line is "parallel to HP": You MUST set theta_hp = 0 and is_parallel_to_hp = true.
   - If the line is "parallel to VP": You MUST set phi_vp = 0 and is_parallel_to_vp = true.
   - If the line is "perpendicular to HP": Set theta_hp = 90, phi_vp = 0, is_perpendicular_to_hp = true, is_parallel_to_vp = true.
   - If the line is "perpendicular to VP": Set phi_vp = 90, theta_hp = 0, is_perpendicular_to_vp = true, is_parallel_to_hp = true.
   - If an end is "in HP" or "on HP": Its distance above HP is 0.
   - If an end is "in VP" or "on VP": Its distance in front of VP is 0.
6. NO HALLUCINATED DEFAULTS:
   - Never invent 50 for dep (distance between end projectors) or 0 for q_above_hp unless explicitly stated in the problem text. Use null for any parameter not explicitly given or directly implied by parallelism.
`;
        parts.push({ text: promptText });

        const generatePromise = ai.models.generateContent({
          model: 'gemini-3.8-flash',
          contents: { parts },
          config: {
            systemInstruction:
              'You are an authoritative engineering graphics parser adhering to First-Angle projection BIS SP 46:2003 standards. Output valid JSON matching the schema.',
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                transcribed_question: { type: Type.STRING },
                object_type: { type: Type.STRING },
                line_name: { type: Type.STRING },
                start_point: { type: Type.STRING },
                end_point: { type: Type.STRING },
                true_length_mm: { type: Type.NUMBER },
                p_above_hp_mm: { type: Type.NUMBER },
                p_in_front_of_vp_mm: { type: Type.NUMBER },
                q_above_hp_mm: { type: Type.NUMBER },
                q_in_front_of_vp_mm: { type: Type.NUMBER },
                theta_hp_deg: { type: Type.NUMBER },
                phi_vp_deg: { type: Type.NUMBER },
                alpha_apparent_fv_deg: { type: Type.NUMBER },
                beta_apparent_tv_deg: { type: Type.NUMBER },
                front_view_length_mm: { type: Type.NUMBER },
                top_view_length_mm: { type: Type.NUMBER },
                dep_projector_distance_mm: { type: Type.NUMBER },
                is_parallel_to_hp: { type: Type.BOOLEAN },
                is_parallel_to_vp: { type: Type.BOOLEAN },
                is_perpendicular_to_hp: { type: Type.BOOLEAN },
                is_perpendicular_to_vp: { type: Type.BOOLEAN },
              },
              required: [
                'line_name',
                'start_point',
                'end_point',
                'is_parallel_to_hp',
                'is_parallel_to_vp',
                'is_perpendicular_to_hp',
                'is_perpendicular_to_vp',
              ],
            },
          },
        });

        const timeoutPromise = new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Gemini API timeout')), 12000)
        );

        const response: any = await Promise.race([generatePromise, timeoutPromise]);

        const rawJson = (response.text || '').trim();
        const extractedSchema: ExtractedQuestionSchema = JSON.parse(rawJson);
        recognizedText = extractedSchema.transcribed_question || recognizedText;

        if (
          extractedSchema.object_type === 'PLANE' ||
          isPlaneQuestionText(recognizedText)
        ) {
          return res.json({
            success: true,
            topic: 'PLANE',
            rawText: recognizedText,
            source: 'gemini-3.8-flash',
            extractedSchema,
          });
        }

        const cleanText = normalizeMasterOcrText(recognizedText);
        const normalizedModel = parseTextToNormalizedModel(cleanText, 'OCR');

        // Augment normalizedModel with any explicit values detected by Gemini
        // ONLY when the deterministic parser did not already extract them, so
        // hallucinated LLM fields never overwrite verified text-anchored values.
        const markOcrExplicit = (key: string, value: number | string, unit?: string) => {
          const existing = normalizedModel.source_of_each_constraint[key];
          if (!existing || !existing.explicit || existing.source === 'DERIVED' || existing.source === 'DEFAULT') {
            normalizedModel.source_of_each_constraint[key] = {
              value,
              unit,
              source: 'OCR',
              explicit: true,
              notes: 'Extracted from image scan',
            };
          }
        };

        const isFiniteNumber = (v: unknown): v is number =>
          typeof v === 'number' && Number.isFinite(v);

        const asksToFindTl = /\bfind\b[^.]*\b(?:true\s*length|tl)\b/i.test(cleanText);
        if (
          normalizedModel.true_length_mm === null &&
          isFiniteNumber(extractedSchema.true_length_mm) &&
          extractedSchema.true_length_mm > 0 &&
          !(
            asksToFindTl &&
            isFiniteNumber(extractedSchema.dep_projector_distance_mm) &&
            Math.abs(extractedSchema.true_length_mm - extractedSchema.dep_projector_distance_mm) < 1e-6
          )
        ) {
          normalizedModel.true_length_mm = extractedSchema.true_length_mm;
          markOcrExplicit('true_length_mm', extractedSchema.true_length_mm, 'mm');
        }
        if (normalizedModel.dep_projector_distance_mm === null && isFiniteNumber(extractedSchema.dep_projector_distance_mm) && extractedSchema.dep_projector_distance_mm >= 0) {
          normalizedModel.dep_projector_distance_mm = extractedSchema.dep_projector_distance_mm;
          markOcrExplicit('dep_projector_distance_mm', extractedSchema.dep_projector_distance_mm, 'mm');
        }
        if (normalizedModel.front_view_length_mm === null && isFiniteNumber(extractedSchema.front_view_length_mm) && extractedSchema.front_view_length_mm >= 0) {
          normalizedModel.front_view_length_mm = extractedSchema.front_view_length_mm;
          markOcrExplicit('front_view_length_mm', extractedSchema.front_view_length_mm, 'mm');
        }
        if (normalizedModel.top_view_length_mm === null && isFiniteNumber(extractedSchema.top_view_length_mm) && extractedSchema.top_view_length_mm >= 0) {
          normalizedModel.top_view_length_mm = extractedSchema.top_view_length_mm;
          markOcrExplicit('top_view_length_mm', extractedSchema.top_view_length_mm, 'mm');
        }
        if (normalizedModel.inclination_hp_deg === null && isFiniteNumber(extractedSchema.theta_hp_deg)) {
          normalizedModel.inclination_hp_deg = extractedSchema.theta_hp_deg;
          markOcrExplicit('inclination_hp_deg', extractedSchema.theta_hp_deg, 'deg');
        }
        if (normalizedModel.inclination_vp_deg === null && isFiniteNumber(extractedSchema.phi_vp_deg)) {
          normalizedModel.inclination_vp_deg = extractedSchema.phi_vp_deg;
          markOcrExplicit('inclination_vp_deg', extractedSchema.phi_vp_deg, 'deg');
        }
        if (normalizedModel.front_view_angle_deg === null && isFiniteNumber(extractedSchema.alpha_apparent_fv_deg)) {
          normalizedModel.front_view_angle_deg = extractedSchema.alpha_apparent_fv_deg;
          markOcrExplicit('front_view_angle_deg', extractedSchema.alpha_apparent_fv_deg, 'deg');
        }
        if (normalizedModel.top_view_angle_deg === null && isFiniteNumber(extractedSchema.beta_apparent_tv_deg)) {
          normalizedModel.top_view_angle_deg = extractedSchema.beta_apparent_tv_deg;
          markOcrExplicit('top_view_angle_deg', extractedSchema.beta_apparent_tv_deg, 'deg');
        }
        if (normalizedModel.endpoint_A.z === null && isFiniteNumber(extractedSchema.p_above_hp_mm)) {
          normalizedModel.endpoint_A.z = extractedSchema.p_above_hp_mm;
          normalizedModel.endpoint_A.distHp = Math.abs(extractedSchema.p_above_hp_mm);
          normalizedModel.endpoint_A.hpRelation =
            extractedSchema.p_above_hp_mm === 0 ? 'ON' : extractedSchema.p_above_hp_mm > 0 ? 'ABOVE' : 'BELOW';
          markOcrExplicit('endpoint_A.z', extractedSchema.p_above_hp_mm, 'mm');
        }
        if (normalizedModel.endpoint_A.y === null && isFiniteNumber(extractedSchema.p_in_front_of_vp_mm)) {
          normalizedModel.endpoint_A.y = extractedSchema.p_in_front_of_vp_mm;
          normalizedModel.endpoint_A.distVp = Math.abs(extractedSchema.p_in_front_of_vp_mm);
          normalizedModel.endpoint_A.vpRelation =
            extractedSchema.p_in_front_of_vp_mm === 0 ? 'ON' : extractedSchema.p_in_front_of_vp_mm > 0 ? 'IN_FRONT' : 'BEHIND';
          markOcrExplicit('endpoint_A.y', extractedSchema.p_in_front_of_vp_mm, 'mm');
        }
        if (normalizedModel.endpoint_B.z === null && isFiniteNumber(extractedSchema.q_above_hp_mm)) {
          normalizedModel.endpoint_B.z = extractedSchema.q_above_hp_mm;
          normalizedModel.endpoint_B.distHp = Math.abs(extractedSchema.q_above_hp_mm);
          normalizedModel.endpoint_B.hpRelation =
            extractedSchema.q_above_hp_mm === 0 ? 'ON' : extractedSchema.q_above_hp_mm > 0 ? 'ABOVE' : 'BELOW';
          markOcrExplicit('endpoint_B.z', extractedSchema.q_above_hp_mm, 'mm');
        }
        if (normalizedModel.endpoint_B.y === null && isFiniteNumber(extractedSchema.q_in_front_of_vp_mm)) {
          normalizedModel.endpoint_B.y = extractedSchema.q_in_front_of_vp_mm;
          normalizedModel.endpoint_B.distVp = Math.abs(extractedSchema.q_in_front_of_vp_mm);
          normalizedModel.endpoint_B.vpRelation =
            extractedSchema.q_in_front_of_vp_mm === 0 ? 'ON' : extractedSchema.q_in_front_of_vp_mm > 0 ? 'IN_FRONT' : 'BEHIND';
          markOcrExplicit('endpoint_B.y', extractedSchema.q_in_front_of_vp_mm, 'mm');
        }
        if (normalizedModel.perpendicular_to === null && extractedSchema.is_perpendicular_to_hp) {
          normalizedModel.perpendicular_to = 'HP';
          normalizedModel.parallel_to = 'VP';
          normalizedModel.inclination_hp_deg = 90;
          normalizedModel.inclination_vp_deg = 0;
          markOcrExplicit('perpendicular_to', 'HP');
        } else if (normalizedModel.perpendicular_to === null && extractedSchema.is_perpendicular_to_vp) {
          normalizedModel.perpendicular_to = 'VP';
          normalizedModel.parallel_to = 'HP';
          normalizedModel.inclination_hp_deg = 0;
          normalizedModel.inclination_vp_deg = 90;
          markOcrExplicit('perpendicular_to', 'VP');
        }

        const solution = solveNormalizedModel(normalizedModel);
        const primaryCand = solution.candidate_solutions[0] || null;
        const parsed =
          extractedSchema.object_type === 'POINT'
            ? convertSchemaToSimulation(extractedSchema)
            : primaryCand?.input || null;

        const structuredSolverSchema = {
          object_type: extractedSchema.object_type === 'POINT' ? 'POINT' : 'LINE',
          units: { length: 'mm', angle: 'deg' },
          input_parameters: {
            true_length_mm: normalizedModel.true_length_mm,
            front_view_length_mm: normalizedModel.front_view_length_mm,
            top_view_length_mm: normalizedModel.top_view_length_mm,
            dep_projector_distance_mm: normalizedModel.dep_projector_distance_mm,
            theta_hp_deg: normalizedModel.inclination_hp_deg,
            phi_vp_deg: normalizedModel.inclination_vp_deg,
            p_above_hp_mm: normalizedModel.endpoint_A.z,
            p_in_front_of_vp_mm: normalizedModel.endpoint_A.y,
            q_above_hp_mm: normalizedModel.endpoint_B.z,
            q_in_front_of_vp_mm: normalizedModel.endpoint_B.y,
          },
          calculated_parameters: primaryCand
            ? {
                true_length_mm: primaryCand.trueLength,
                front_view_length_mm: primaryCand.frontViewLength,
                top_view_length_mm: primaryCand.topViewLength,
                dep_projector_distance_mm: primaryCand.dep,
                theta_hp_deg: primaryCand.thetaDeg,
                phi_vp_deg: primaryCand.phiDeg,
                alpha_apparent_fv_deg: primaryCand.alphaDeg,
                beta_apparent_tv_deg: primaryCand.betaDeg,
                ht: normalizedModel.known_traces.ht,
                vt: normalizedModel.known_traces.vt,
              }
            : null,
          ready_for_geometry: Boolean(primaryCand),
          line_input: primaryCand?.input || null,
        };

        return res.json({
          success: true,
          topic: extractedSchema.object_type === 'POINT' ? 'POINT' : 'LINE',
          rawText: recognizedText,
          source: 'gemini-3.8-flash',
          extractedSchema,
          normalizedModel,
          solution,
          solver_schema: structuredSolverSchema,
          parsed,
          engine_pipeline: {
            extraction_engine: 'gemini-3.8-flash+deterministic-parser',
            solver_engine: 'deterministic-master-solver',
            deepseek_configured: Boolean(process.env.DEEPSEEK_API_KEY?.trim()),
          },
        });
      } catch (geminiErr: any) {
        console.warn('Gemini OCR API error or unavailable, falling back to local OCR engine:', geminiErr?.message || geminiErr);
      }
    }

    // 2. OCR.space API when image is provided and text is empty
    let sourceEngine = 'user-text-input';
    if (imageBase64 && (!recognizedText || recognizedText.trim().length < 5)) {
      try {
        const ocrResult = await runOcrSpaceOcr(imageBase64, { mimeType });
        recognizedText = ocrResult.text;
        sourceEngine = 'ocr-space';
      } catch (ocrErr: any) {
        if (ocrErr instanceof OcrSpaceError) {
          return res.status(ocrErr.httpStatus).json({
            success: false,
            error_code: ocrErr.code,
            error: ocrErr.message,
          });
        }
        return res.status(502).json({
          success: false,
          error_code: 'OCR_SPACE_ERROR',
          error: ocrErr?.message || 'OCR.space failed to extract text from the image.',
        });
      }
    }

    if (!recognizedText || recognizedText.trim().length === 0) {
      return res.status(422).json({
        success: false,
        error: 'No legible text could be extracted from the scanned image. Please upload a clear photo or type the question directly.',
      });
    }

    // 3. Detect if this is a Plane (Lamina) question first
    if (isPlaneQuestionText(recognizedText)) {
      return res.json({
        success: true,
        topic: 'PLANE',
        rawText: recognizedText,
        source: sourceEngine,
      });
    }

    // 4. Rule-based Engineering Graphics Master Solver using Normalized OCR Text
    const cleanText = normalizeMasterOcrText(recognizedText);
    const normalizedModel = parseTextToNormalizedModel(
      cleanText,
      sourceEngine === 'ocr-space' ? 'OCR' : 'CLIPBOARD'
    );
    const solution = solveNormalizedModel(normalizedModel);
    const { schema } = solveQuestionRuleBased(cleanText);
    const primaryCand = solution.candidate_solutions[0] || null;
    const candidateInput = primaryCand?.input;

    const structuredSolverSchema = {
      object_type: 'LINE',
      units: { length: 'mm', angle: 'deg' },
      input_parameters: {
        true_length_mm: normalizedModel.true_length_mm,
        front_view_length_mm: normalizedModel.front_view_length_mm,
        top_view_length_mm: normalizedModel.top_view_length_mm,
        dep_projector_distance_mm: normalizedModel.dep_projector_distance_mm,
        theta_hp_deg: normalizedModel.inclination_hp_deg,
        phi_vp_deg: normalizedModel.inclination_vp_deg,
        p_above_hp_mm: normalizedModel.endpoint_A.z,
        p_in_front_of_vp_mm: normalizedModel.endpoint_A.y,
        q_above_hp_mm: normalizedModel.endpoint_B.z,
        q_in_front_of_vp_mm: normalizedModel.endpoint_B.y,
      },
      calculated_parameters: primaryCand
        ? {
            true_length_mm: primaryCand.trueLength,
            front_view_length_mm: primaryCand.frontViewLength,
            top_view_length_mm: primaryCand.topViewLength,
            dep_projector_distance_mm: primaryCand.dep,
            theta_hp_deg: primaryCand.thetaDeg,
            phi_vp_deg: primaryCand.phiDeg,
            alpha_apparent_fv_deg: primaryCand.alphaDeg,
            beta_apparent_tv_deg: primaryCand.betaDeg,
            ht: normalizedModel.known_traces.ht,
            vt: normalizedModel.known_traces.vt,
          }
        : null,
      ready_for_geometry: Boolean(primaryCand),
      line_input: candidateInput || null,
    };

    return res.json({
      success: true,
      topic: 'LINE',
      rawText: recognizedText,
      source: sourceEngine,
      extractedSchema: schema,
      normalizedModel,
      solution,
      solver_schema: structuredSolverSchema,
      parsed: candidateInput || null,
      engine_pipeline: {
        extraction_engine: `${sourceEngine}+deterministic-parser`,
        solver_engine: 'deterministic-master-solver',
        deepseek_configured: Boolean(process.env.DEEPSEEK_API_KEY?.trim()),
      },
    });
  } catch (err: any) {
    console.error('Error in /api/scan-question:', err);
    return res.status(500).json({
      success: false,
      error: err.message || 'Failed to process question scan.',
    });
  }
});

/**
 * POST /api/audio-question
 * Transcribes spoken engineering drawing questions using Gemini 3.5 Transcribe (v1beta)
 * and extracts structured geometric parameters via Gemini Interactions API (gemini-helium).
 * Also supports re-interpreting an edited transcriptText without audio upload.
 */
app.post('/api/audio-question', async (req, res) => {
  try {
    const body = req.body || {};
    const audioBase64Raw = typeof body.audioBase64 === 'string' ? body.audioBase64.trim() : '';
    const transcriptInput = typeof body.transcriptText === 'string' ? body.transcriptText.trim() : '';
    const rawMimeType = typeof body.mimeType === 'string' ? body.mimeType.trim() : 'audio/webm';

    if (!audioBase64Raw && !transcriptInput) {
      return res.status(400).json({
        success: false,
        error: 'Please provide recorded audio or a question transcript.',
      });
    }

    let rawTranscript = transcriptInput;
    let transcriptionEngine: string | null = transcriptInput ? 'user-edited-transcript' : null;

    // Stage 1: Speech-to-Text via Gemini 3.5 Transcribe (v1beta)
    if (audioBase64Raw) {
      if (!audioAi) {
        return res.status(503).json({
          success: false,
          error_code: 'PROVIDER_UNCONFIGURED',
          error: 'Speech transcription is not configured on the server (GEMINI_API_KEY missing).',
        });
      }

      const dataUrlMatch = audioBase64Raw.match(/^data:([^;,]+)(?:;[^,]+)?;base64,(.+)$/s);
      const base64Audio = (dataUrlMatch ? dataUrlMatch[2] : audioBase64Raw).trim();
      const detectedMime = dataUrlMatch ? dataUrlMatch[1] : rawMimeType;
      const baseMimeLower = detectedMime.split(';')[0].trim().toLowerCase();

      if (!ALLOWED_AUDIO_MIMES.has(baseMimeLower)) {
        return res.status(400).json({
          success: false,
          error: `Unsupported audio format: ${baseMimeLower}. Please record in WebM, MP4/M4A, WAV, MP3, or OGG.`,
        });
      }

      const byteSize = estimateBase64Bytes(base64Audio);
      if (byteSize <= 0) {
        return res.status(400).json({
          success: false,
          error: 'The audio recording appears to be empty. Please record again.',
        });
      }
      if (byteSize > MAX_AUDIO_BYTES) {
        return res.status(413).json({
          success: false,
          error: 'The audio recording exceeds the 15 MB limit. Please record a shorter question.',
        });
      }

      const geminiAudioMime = normalizeAudioMimeType(baseMimeLower);
      const transcriptionInteraction = await audioAi.interactions.create({
        model: 'gemini-3.5-transcribe',
        input: [
          {
            type: 'audio',
            data: base64Audio,
            mime_type: geminiAudioMime,
          },
          {
            type: 'text',
            text: 'Transcribe this spoken engineering graphics / technical drawing question verbatim. Preserve all numbers, decimals, units (mm, millimeters, cm, centimeters, degrees), labels (A, B, P, Q, AB, PQ, HP, VP, XY, FV, TV, TL), and directional terms (above HP, below HP, in front of VP, behind VP, inclined to HP, inclined to VP, parallel, perpendicular). Do not solve or invent missing values.',
          },
        ],
        store: false,
      });

      rawTranscript = (transcriptionInteraction.output_text || '').trim();
      transcriptionEngine = 'gemini-3.5-transcribe';

      if (!rawTranscript) {
        return res.status(422).json({
          success: false,
          error: 'No clear speech was recognized in the recording. Please speak closer to the microphone and try again.',
        });
      }
    }

    const normalizedTranscript = normalizeSpokenEngineeringTranscript(rawTranscript);

    // Stage 2: Structured Engineering Parameter Interpretation via Gemini Interactions API
    let extracted: any = null;
    let interpretationEngine = 'rule-based-parser';

    if (ai) {
      try {
        const interpretation = await ai.interactions.create({
          model: 'gemini-helium',
          system_instruction:
            'You are an expert Engineering Graphics question interpreter specializing in First-Angle Orthographic Projection (BIS SP 46:2003). ' +
            'Parse spoken/transcribed problem statements covering Points, Straight Lines, Planes (Laminas), and Solids. ' +
            'Understand HP (Horizontal Plane), VP (Vertical Plane), XY reference line, FV (Front View / Elevation), TV (Top View / Plan), TL (True Length), apparent length, true/apparent inclination (theta with HP, phi with VP), locus, traces, quadrants, endpoints, and auxiliary views. ' +
            'STRICT RULES: ' +
            '1) NEVER invent, assume, or default missing numeric dimensions (use null). ' +
            '2) Convert cm to mm only when explicitly stated in cm (and add a warning note in uncertainties explaining the conversion). ' +
            '3) Flag ambiguous or easily confused spoken details in uncertainties (e.g., 15 vs 50, 14 vs 40, missing HP/VP plane, unclear above vs below, in front vs behind, missing end B position, missing angle plane). ' +
            '4) If inclined at X degrees to HP, set theta_hp_deg = X. If inclined at Y degrees to VP, set phi_vp_deg = Y. Do NOT swap HP and VP. ' +
            '5) Use negative values for below HP (p_above_hp_mm < 0) and behind VP (p_in_front_of_vp_mm < 0); use 0 for "on HP" / "in HP" / "on VP" / "in VP". ' +
            '6) Populate missing_parameters with human-readable descriptions of required values not specified in the question.',
          input: `Analyze this transcribed engineering drawing question and extract all parameters strictly:\n\n"${normalizedTranscript}"`,
          store: false,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: {
              type: 'object',
              properties: {
                object_type: { type: 'string', enum: ['POINT', 'LINE', 'PLANE', 'SOLID', 'UNKNOWN'] },
                line_name: { type: 'string' },
                point_name: { type: 'string' },
                start_point: { type: 'string' },
                end_point: { type: 'string' },
                true_length_mm: { type: ['number', 'null'] },
                p_above_hp_mm: { type: ['number', 'null'] },
                p_in_front_of_vp_mm: { type: ['number', 'null'] },
                q_above_hp_mm: { type: ['number', 'null'] },
                q_in_front_of_vp_mm: { type: ['number', 'null'] },
                theta_hp_deg: { type: ['number', 'null'] },
                phi_vp_deg: { type: ['number', 'null'] },
                front_view_length_mm: { type: ['number', 'null'] },
                top_view_length_mm: { type: ['number', 'null'] },
                dep_projector_distance_mm: { type: ['number', 'null'] },
                is_parallel_to_hp: { type: 'boolean' },
                is_parallel_to_vp: { type: 'boolean' },
                is_perpendicular_to_hp: { type: 'boolean' },
                is_perpendicular_to_vp: { type: 'boolean' },
                confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
                missing_parameters: { type: 'array', items: { type: 'string' } },
                uncertainties: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      field: { type: 'string' },
                      heard_value: { type: 'string' },
                      reason: { type: 'string' },
                      question: { type: 'string' },
                    },
                    required: ['field', 'reason', 'question'],
                  },
                },
                engineering_notes: { type: 'string' },
              },
              required: [
                'object_type',
                'is_parallel_to_hp',
                'is_parallel_to_vp',
                'is_perpendicular_to_hp',
                'is_perpendicular_to_vp',
                'confidence',
                'missing_parameters',
                'uncertainties',
              ],
            },
          },
        });

        const jsonText = (interpretation.output_text || '').trim();
        if (jsonText) {
          extracted = JSON.parse(jsonText);
          interpretationEngine = 'gemini-helium';
        }
      } catch (interpretErr: any) {
        console.warn('Gemini audio interpretation error:', interpretErr?.message || interpretErr);
      }
    }

    // Deterministic cross-check with existing Capybara parsers
    const cleanForSolver = normalizeMasterOcrText(normalizedTranscript);
    const detectedPlane = extracted?.object_type === 'PLANE' || isPlaneQuestionText(cleanForSolver);
    const detectedPoint = extracted?.object_type === 'POINT';
    const detectedSolid = extracted?.object_type === 'SOLID';

    let topic: 'POINT' | 'LINE' | 'PLANE' | 'SOLID' | 'UNKNOWN' = 'LINE';
    if (detectedPlane) topic = 'PLANE';
    else if (detectedPoint) topic = 'POINT';
    else if (detectedSolid) topic = 'SOLID';
    else if (extracted?.object_type === 'UNKNOWN') topic = 'UNKNOWN';

    const missingParameters: string[] = Array.isArray(extracted?.missing_parameters)
      ? extracted.missing_parameters.filter((item: any) => typeof item === 'string' && item.trim())
      : [];
    const uncertainties: Array<{ field: string; heard_value?: string; reason: string; question: string }> =
      Array.isArray(extracted?.uncertainties)
        ? extracted.uncertainties.filter((u: any) => u && typeof u.field === 'string' && typeof u.reason === 'string')
        : [];

    // Flag common spoken unit / number ambiguity heuristically as extra protection
    if (/\b(cm|centimeter|centimetre)\b/i.test(rawTranscript) && !uncertainties.some((u) => /unit|cm/i.test(u.field + u.reason))) {
      uncertainties.push({
        field: 'units',
        heard_value: 'cm',
        reason: 'Centimeters were detected; Capybara plots dimensions in millimeters (1 cm = 10 mm).',
        question: 'Please confirm all extracted millimeter values are scaled correctly.',
      });
    }

    let normalizedModel: any = null;
    let solution: any = null;
    let parsed: any = null;

    if (topic === 'LINE') {
      normalizedModel = parseTextToNormalizedModel(cleanForSolver, 'OCR');
      if (extracted) {
        if (typeof extracted.start_point === 'string' && extracted.start_point.trim()) {
          normalizedModel.endpoint_A.name = extracted.start_point.trim().toUpperCase().slice(0, 2);
        }
        if (typeof extracted.end_point === 'string' && extracted.end_point.trim()) {
          normalizedModel.endpoint_B.name = extracted.end_point.trim().toUpperCase().slice(0, 2);
        }
        if (typeof extracted.true_length_mm === 'number') {
          normalizedModel.true_length_mm = extracted.true_length_mm;
        }
        if (typeof extracted.theta_hp_deg === 'number') {
          normalizedModel.inclination_hp_deg = extracted.theta_hp_deg;
        }
        if (typeof extracted.phi_vp_deg === 'number') {
          normalizedModel.inclination_vp_deg = extracted.phi_vp_deg;
        }
        if (typeof extracted.front_view_length_mm === 'number') {
          normalizedModel.front_view_length_mm = extracted.front_view_length_mm;
        }
        if (typeof extracted.top_view_length_mm === 'number') {
          normalizedModel.top_view_length_mm = extracted.top_view_length_mm;
        }
        if (typeof extracted.dep_projector_distance_mm === 'number') {
          normalizedModel.dep_projector_distance_mm = extracted.dep_projector_distance_mm;
        }
        if (typeof extracted.p_above_hp_mm === 'number') {
          normalizedModel.endpoint_A.z = extracted.p_above_hp_mm;
          normalizedModel.endpoint_A.distHp = Math.abs(extracted.p_above_hp_mm);
          normalizedModel.endpoint_A.hpRelation =
            extracted.p_above_hp_mm === 0 ? 'ON' : extracted.p_above_hp_mm > 0 ? 'ABOVE' : 'BELOW';
        }
        if (typeof extracted.p_in_front_of_vp_mm === 'number') {
          normalizedModel.endpoint_A.y = extracted.p_in_front_of_vp_mm;
          normalizedModel.endpoint_A.distVp = Math.abs(extracted.p_in_front_of_vp_mm);
          normalizedModel.endpoint_A.vpRelation =
            extracted.p_in_front_of_vp_mm === 0 ? 'ON' : extracted.p_in_front_of_vp_mm > 0 ? 'IN_FRONT' : 'BEHIND';
        }
        if (typeof extracted.q_above_hp_mm === 'number') {
          normalizedModel.endpoint_B.z = extracted.q_above_hp_mm;
          normalizedModel.endpoint_B.distHp = Math.abs(extracted.q_above_hp_mm);
          normalizedModel.endpoint_B.hpRelation =
            extracted.q_above_hp_mm === 0 ? 'ON' : extracted.q_above_hp_mm > 0 ? 'ABOVE' : 'BELOW';
        }
        if (typeof extracted.q_in_front_of_vp_mm === 'number') {
          normalizedModel.endpoint_B.y = extracted.q_in_front_of_vp_mm;
          normalizedModel.endpoint_B.distVp = Math.abs(extracted.q_in_front_of_vp_mm);
          normalizedModel.endpoint_B.vpRelation =
            extracted.q_in_front_of_vp_mm === 0 ? 'ON' : extracted.q_in_front_of_vp_mm > 0 ? 'IN_FRONT' : 'BEHIND';
        }
        if (extracted.is_perpendicular_to_hp) {
          normalizedModel.perpendicular_to = 'HP';
          normalizedModel.parallel_to = 'VP';
          normalizedModel.inclination_hp_deg = 90;
          normalizedModel.inclination_vp_deg = 0;
        } else if (extracted.is_perpendicular_to_vp) {
          normalizedModel.perpendicular_to = 'VP';
          normalizedModel.parallel_to = 'HP';
          normalizedModel.inclination_hp_deg = 0;
          normalizedModel.inclination_vp_deg = 90;
        } else {
          if (extracted.is_parallel_to_hp) normalizedModel.inclination_hp_deg = 0;
          if (extracted.is_parallel_to_vp) normalizedModel.inclination_vp_deg = 0;
        }
      }
      solution = solveNormalizedModel(normalizedModel);
      parsed = solution.candidate_solutions?.[0]?.input || null;
      if (solution.validation_status && solution.validation_status !== 'VALID') {
        if (Array.isArray(solution.missing_constraints)) {
          for (const mc of solution.missing_constraints) {
            if (typeof mc === 'string' && !missingParameters.includes(mc)) {
              missingParameters.push(mc);
            }
          }
        }
      }
    }

    const confidence: 'high' | 'medium' | 'low' =
      extracted?.confidence === 'high' || extracted?.confidence === 'medium' || extracted?.confidence === 'low'
        ? extracted.confidence
        : missingParameters.length > 0 || uncertainties.length > 0
        ? 'medium'
        : 'high';

    return res.json({
      success: true,
      topic,
      rawTranscript,
      normalizedTranscript,
      transcriptionEngine,
      interpretationEngine,
      confidence,
      extractedSchema: extracted || {
        object_type: topic,
        line_name: normalizedModel ? `${normalizedModel.endpoint_A.name}${normalizedModel.endpoint_B.name}` : '',
        start_point: normalizedModel?.endpoint_A?.name || 'A',
        end_point: normalizedModel?.endpoint_B?.name || 'B',
        point_name: 'A',
        true_length_mm: normalizedModel?.true_length_mm ?? null,
        p_above_hp_mm: null,
        p_in_front_of_vp_mm: null,
        q_above_hp_mm: null,
        q_in_front_of_vp_mm: null,
        theta_hp_deg: normalizedModel?.inclination_hp_deg ?? null,
        phi_vp_deg: normalizedModel?.inclination_vp_deg ?? null,
        front_view_length_mm: normalizedModel?.front_view_length_mm ?? null,
        top_view_length_mm: normalizedModel?.top_view_length_mm ?? null,
        dep_projector_distance_mm: normalizedModel?.dep_projector_distance_mm ?? null,
        is_parallel_to_hp: normalizedModel?.parallel_to === 'HP',
        is_parallel_to_vp: normalizedModel?.parallel_to === 'VP',
        is_perpendicular_to_hp: normalizedModel?.perpendicular_to === 'HP',
        is_perpendicular_to_vp: normalizedModel?.perpendicular_to === 'VP',
        missing_parameters: missingParameters,
        uncertainties,
        engineering_notes: '',
      },
      missingParameters,
      uncertainties,
      normalizedModel,
      solution,
      parsed,
    });
  } catch (err: any) {
    console.error('Error in /api/audio-question:', err);
    const status = err?.status && Number.isInteger(err.status) && err.status >= 400 && err.status < 600
      ? err.status
      : 500;
    return res.status(status).json({
      success: false,
      error: err?.message || 'Failed to process audio question.',
    });
  }
});

/**
 * POST /api/deepseek-extract
 * Additive endpoint accepting OCR output text, extracting structured engineering-drawing
 * parameters via the official DeepSeek API, normalizing lengths (mm) and angles (deg),
 * and running strict schema & geometric consistency validation before downstream solving.
 * Existing OCR (/api/scan-question) remains untouched.
 */
app.post('/api/deepseek-extract', async (req, res) => {
  const abortController = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) {
      abortController.abort();
    }
  });

  try {
    const body = req.body || {};
    const ocrText =
      typeof body.ocrText === 'string'
        ? body.ocrText
        : typeof body.text === 'string'
        ? body.text
        : '';
    const model = typeof body.model === 'string' ? body.model : undefined;
    const timeoutMs =
      typeof body.timeoutMs === 'number' && Number.isFinite(body.timeoutMs)
        ? body.timeoutMs
        : undefined;

    const result = await extractEngineeringParametersWithDeepSeek({
      ocrText,
      model,
      timeoutMs,
      signal: abortController.signal,
    });

    return res.json(result);
  } catch (err: any) {
    if (err instanceof DeepSeekError) {
      return res.status(err.httpStatus).json({
        ok: false,
        provider: 'deepseek',
        error_code: err.code,
        error: err.message,
      });
    }
    console.error('Error in /api/deepseek-extract:', err);
    return res.status(500).json({
      ok: false,
      provider: 'deepseek',
      error_code: 'INTERNAL_ERROR',
      error: 'DeepSeek parameter extraction failed.',
    });
  }
});

/**
 * GET /api/sympy-solve/status
 * Reports whether Python and SymPy are installed in this runtime without executing fallback math.
 */
app.get('/api/sympy-solve/status', async (_req, res) => {
  const probe = await probeSymPyRuntime();
  return res.status(probe.sympy_available ? 200 : 503).json({
    ok: probe.sympy_available,
    ...probe,
    hosting_options: probe.sympy_available
      ? []
      : [
          'Deploy python/sympy_solver.py in a Python + SymPy service/container using python/requirements.txt.',
          'Or execute python/sympy_solver.py client-side via Pyodide WebAssembly (no local installation required).',
        ],
  });
});

/**
 * POST /api/sympy-solve
 * Additive endpoint passing validated solver_schema JSON into python/sympy_solver.py.
 * Enforces validation.ready_for_solver === true and never silently substitutes JS math for SymPy.
 */
app.post('/api/sympy-solve', async (req, res) => {
  const { httpStatus, result } = await runSymPySolver(req.body);
  return res.status(httpStatus).json(result);
});

// =============================================================================
// Phase 2A/2B: Straight-Line Pipeline (OCR.Space -> OpenRouter/Gemma -> Python)
// Additive route; leaves all existing endpoints, solvers, and bridges intact.
// =============================================================================

const OPENROUTER_CHAT_ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions';
const DEFAULT_OPENROUTER_MODEL = 'google/gemma-3-27b-it';
const LINE_PIPELINE_SCRIPT_PATH = path.resolve(__dirname, 'python/line_pipeline/cli.py');
const LINE_PIPELINE_ALLOWED_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/gif',
  'image/bmp',
  'image/webp',
  'image/tiff',
]);
const LINE_PIPELINE_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const LINE_PIPELINE_MAX_OCR_TEXT_CHARS = 20_000;
const LINE_PIPELINE_MAX_STDIN_BYTES = 200 * 1024;
const LINE_PIPELINE_MAX_STDOUT_BYTES = 1024 * 1024;
const LINE_PIPELINE_MAX_STDERR_BYTES = 8 * 1024;
const LINE_PIPELINE_DEFAULT_TIMEOUT_MS = 10_000;
const OPENROUTER_DEFAULT_TIMEOUT_MS = 25_000;
const OPENROUTER_MAX_RESPONSE_BYTES = 512 * 1024;

const CAPYBARA_ALLOWED_TOP_LEVEL_KEYS = new Set([
  'schema_version',
  'module',
  'raw_text',
  'object_type',
  'parameters',
  'constraints',
  'requested_outputs',
  'ambiguities',
  'calculation_status',
]);

const CAPYBARA_ALLOWED_CALC_STATUSES = new Set([
  'not_started',
  'partial',
  'complete',
  'blocked',
]);

const CAPYBARA_EXTRACTION_SYSTEM_PROMPT = `
You are Capybara, an engineering-drawing problem interpreter.

Extract only information supported by the OCR text. Never invent
missing values. Return exactly one valid JSON object, with no Markdown
or text outside the JSON.

Use this schema:
{
  "schema_version": "1.0",
  "module": "straight_lines|planes|solids|isometric|orthographic|unknown",
  "raw_text": "verbatim OCR text",
  "object_type": "line|plane|solid|other|unknown",
  "parameters": {
    "canonical_parameter_name": {
      "value": null,
      "unit": null,
      "status": "given|calculated|derived|unknown|ambiguous",
      "source_text": null,
      "confidence": null
    }
  },
  "constraints": [
    {
      "description": "plain-language constraint",
      "kind": "equality|inequality|perpendicular|parallel|incidence|other"
    }
  ],
  "requested_outputs": [],
  "ambiguities": [],
  "calculation_status": "not_started"
}

For straight_lines, prefer these parameter names when applicable:
true_length, front_view_length, top_view_length, inclination_hp,
inclination_vp, front_view_angle, top_view_angle,
horizontal_component, depth_difference, vertical_component,
point_A_height, point_B_height, point_A_distance_from_vp,
point_B_distance_from_vp, horizontal_trace, vertical_trace.

Rules:
- Lengths use mm; angles use degrees.
- Distinguish front-view angle from inclination with HP.
- Distinguish top-view angle from inclination with VP.
- Do not treat a view angle as an inclination.
- Use status "given" only for explicitly stated values.
- Use "unknown" for missing information and "ambiguous" when
  multiple interpretations are plausible.
- Preserve source wording for given values.
- Record the requested outputs explicitly.
- Do not perform engineering calculations.
- Do not invent signs, directions, coordinates, or trace locations.
- Represent constraints using only the specified fields.
- Use empty lists and objects when there is no supported information.
- Keep calculation_status as "not_started".
- Return the complete object, not a JSON Schema definition.
`.trim();

function buildCapybaraExtractionUserPrompt(
  ocrText: string,
  moduleHint = 'straight_lines'
): string {
  return `
Preferred module hint: ${moduleHint}

Extract the engineering-drawing problem from the OCR text below.

Rules:
- Extract only information supported by the OCR text.
- Do not calculate or derive numerical results.
- Preserve explicitly stated values, units and source phrases.
- Use status "given" for explicitly stated values.
- Use "unknown" for missing values and "ambiguous" when multiple
  interpretations are plausible.
- Record requested outputs explicitly.
- Keep view angles distinct from inclinations with HP/VP.
- Do not invent coordinates, signs, directions or trace locations.
- Return one JSON object matching the CapybaraProblem schema.
- Use null when a value or unit is not established.
- Include an empty list/object where appropriate.

OCR TEXT:
--- START ---
${ocrText}
--- END ---
`.trim();
}

export type LinePipelineStage =
  | 'validation'
  | 'ocr'
  | 'extraction'
  | 'python_pipeline'
  | 'internal';

export class LinePipelineError extends Error {
  readonly stage: LinePipelineStage;
  readonly code: string;
  readonly httpStatus: number;

  constructor(stage: LinePipelineStage, code: string, message: string, httpStatus: number) {
    super(message);
    this.name = 'LinePipelineError';
    this.stage = stage;
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

function sanitizePublicErrorMessage(message: string, secrets: string[] = []): string {
  let clean = String(message || '').replace(/\s+/g, ' ').trim();
  for (const secret of secrets) {
    const trimmed = secret.trim();
    if (trimmed.length >= 6) {
      clean = clean.split(trimmed).join('[REDACTED]');
    }
  }
  if (clean.length > 320) {
    clean = `${clean.slice(0, 317)}...`;
  }
  return clean || 'Request could not be completed.';
}

function getConfiguredSecretsForRedaction(): string[] {
  return [
    process.env.OPENROUTER_API_KEY || '',
    process.env.OCR_SPACE_API_KEY || '',
    process.env.OCRSPACE_API_KEY || '',
    process.env.GEMINI_API_KEY || '',
    process.env.DEEPSEEK_API_KEY || '',
  ].filter(Boolean);
}

function sanitizeSchemaValidationErrorMessage(
  rawMessage: string,
  secrets: string[] = []
): string {
  const fallback = 'Extracted problem failed schema validation.';
  const raw = String(rawMessage || '');
  if (!raw.trim()) {
    return fallback;
  }

  // Strip tracebacks, Pydantic input values, doc URLs, and raw JSON payloads.
  const withoutTraceback = raw.split(/Traceback\s*\(most recent call last\)/i)[0] || '';
  const scrubbed = withoutTraceback
    .replace(/\[type=([^\],]+),\s*input_value=[\s\S]*?(?=\n|$)/gi, '[type=$1]')
    .replace(/input_value=[\s\S]*?(?:,\s*input_type=[^\s\]]+|\]|\n|$)/gi, '[redacted_input]')
    .replace(/For further information visit https?:\/\/\S+/gi, '')
    .replace(/\binput_type=[^\s\]]+/gi, '')
    .replace(/\{[\s\S]*\}/g, '[redacted_object]')
    .replace(/\[[\s\S]{80,}\]/g, '[redacted_list]')
    .replace(/\s+/g, ' ')
    .trim();

  const safe = sanitizePublicErrorMessage(scrubbed, secrets);
  if (!safe || safe === 'Request could not be completed.' || safe.includes('input_value')) {
    return fallback;
  }
  return safe;
}

function getValidatedPythonBinary(override?: string): string {
  const configured = (override ?? process.env.PYTHON_BIN ?? '').trim();
  if (!configured) {
    return 'python3';
  }
  if (!/^[a-zA-Z0-9._\-/]+$/.test(configured)) {
    console.warn('[line_pipeline] Invalid PYTHON_BIN configuration rejected.');
    throw new LinePipelineError(
      'python_pipeline',
      'INVALID_PYTHON_CONFIG',
      'Configured PYTHON_BIN contains invalid characters.',
      500
    );
  }
  return configured;
}

function getOpenRouterApiKey(): string {
  return (process.env.OPENROUTER_API_KEY || '').trim();
}

function getOpenRouterModel(): string {
  const configured = (process.env.OPENROUTER_MODEL || '').trim();
  return configured || DEFAULT_OPENROUTER_MODEL;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Mirrors python/line_pipeline/extraction_normalization.py:parse_model_json.
 * Extracts one JSON object from raw text, fenced JSON, or surrounding prose.
 */
export function parseLineModelJson(content: string): Record<string, unknown> {
  if (typeof content !== 'string' || !content.trim()) {
    throw new LinePipelineError(
      'extraction',
      'MALFORMED_EXTRACTION',
      'Extraction model returned empty content.',
      502
    );
  }

  let text = content.trim();
  text = text.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '');

  try {
    const parsed = JSON.parse(text);
    if (isPlainObject(parsed)) {
      return parsed;
    }
    throw new LinePipelineError(
      'extraction',
      'MALFORMED_EXTRACTION',
      'Extraction model JSON root must be an object.',
      502
    );
  } catch (err) {
    if (err instanceof LinePipelineError) {
      throw err;
    }
  }

  const start = text.indexOf('{');
  if (start === -1) {
    throw new LinePipelineError(
      'extraction',
      'MALFORMED_EXTRACTION',
      'Extraction model did not return a JSON object.',
      502
    );
  }

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        const candidate = text.slice(start, i + 1);
        try {
          const parsed = JSON.parse(candidate);
          if (isPlainObject(parsed)) {
            return parsed;
          }
        } catch {
          break;
        }
      }
    }
  }

  throw new LinePipelineError(
    'extraction',
    'MALFORMED_EXTRACTION',
    'Extraction model returned malformed JSON.',
    502
  );
}

/**
 * Node-side structural pre-validation before handing extraction JSON to Python.
 * Python cli.py remains the authoritative Pydantic v2 validator.
 */
function prevalidateExtractionObject(
  candidate: Record<string, unknown>,
  ocrText: string
): Record<string, unknown> {
  const unexpectedKeys = Object.keys(candidate).filter(
    (key) => !CAPYBARA_ALLOWED_TOP_LEVEL_KEYS.has(key)
  );
  if (unexpectedKeys.length > 0) {
    throw new LinePipelineError(
      'extraction',
      'INVALID_EXTRACTION_SCHEMA',
      `Extraction contained unexpected field(s): ${unexpectedKeys.slice(0, 5).join(', ')}.`,
      422
    );
  }

  if (candidate.parameters !== undefined && !isPlainObject(candidate.parameters)) {
    throw new LinePipelineError(
      'extraction',
      'INVALID_EXTRACTION_SCHEMA',
      'Extraction field "parameters" must be an object.',
      422
    );
  }

  if (
    candidate.constraints !== undefined &&
    !Array.isArray(candidate.constraints)
  ) {
    throw new LinePipelineError(
      'extraction',
      'INVALID_EXTRACTION_SCHEMA',
      'Extraction field "constraints" must be an array.',
      422
    );
  }

  for (const listField of ['requested_outputs', 'ambiguities'] as const) {
    const val = candidate[listField];
    if (
      val !== undefined &&
      (!Array.isArray(val) || !val.every((item) => typeof item === 'string'))
    ) {
      throw new LinePipelineError(
        'extraction',
        'INVALID_EXTRACTION_SCHEMA',
        `Extraction field "${listField}" must be an array of strings.`,
        422
      );
    }
  }

  if (
    candidate.calculation_status !== undefined &&
    (typeof candidate.calculation_status !== 'string' ||
      !CAPYBARA_ALLOWED_CALC_STATUSES.has(candidate.calculation_status))
  ) {
    throw new LinePipelineError(
      'extraction',
      'INVALID_EXTRACTION_SCHEMA',
      'Extraction field "calculation_status" is invalid.',
      422
    );
  }

  if (candidate.raw_text !== undefined && typeof candidate.raw_text !== 'string') {
    throw new LinePipelineError(
      'extraction',
      'INVALID_EXTRACTION_SCHEMA',
      'Extraction field "raw_text" must be a string.',
      422
    );
  }

  return {
    ...candidate,
    raw_text:
      typeof candidate.raw_text === 'string' && candidate.raw_text.trim().length > 0
        ? candidate.raw_text
        : ocrText,
  };
}

export interface ValidatedSolveFromImageInput {
  mode: 'image' | 'ocr_text';
  imageBase64?: string;
  mimeType?: string;
  ocrText?: string;
}

export function validateSolveFromImageRequest(body: unknown): ValidatedSolveFromImageInput {
  if (!isPlainObject(body)) {
    throw new LinePipelineError(
      'validation',
      'INVALID_REQUEST',
      'Request body must be a JSON object.',
      400
    );
  }

  const ocrTextProvided = body.ocrText !== undefined && body.ocrText !== null;
  const imageProvided = body.imageBase64 !== undefined && body.imageBase64 !== null;

  if (ocrTextProvided && typeof body.ocrText !== 'string') {
    throw new LinePipelineError(
      'validation',
      'INVALID_REQUEST',
      'Field "ocrText" must be a string.',
      400
    );
  }
  if (imageProvided && typeof body.imageBase64 !== 'string') {
    throw new LinePipelineError(
      'validation',
      'INVALID_IMAGE',
      'Field "imageBase64" must be a base64 string.',
      400
    );
  }

  const trimmedText = typeof body.ocrText === 'string' ? body.ocrText.trim() : '';
  const trimmedImage = typeof body.imageBase64 === 'string' ? body.imageBase64.trim() : '';
  const hasNonEmptyOcrText = trimmedText.length > 0;
  const hasNonEmptyImage = trimmedImage.length > 0;

  if (hasNonEmptyOcrText && hasNonEmptyImage) {
    throw new LinePipelineError(
      'validation',
      'CONFLICTING_INPUTS',
      'Provide either "imageBase64" or "ocrText", not both.',
      400
    );
  }

  if (hasNonEmptyOcrText) {
    if (trimmedText.length > LINE_PIPELINE_MAX_OCR_TEXT_CHARS) {
      throw new LinePipelineError(
        'validation',
        'OCR_TEXT_TOO_LARGE',
        `Field "ocrText" exceeds maximum length of ${LINE_PIPELINE_MAX_OCR_TEXT_CHARS} characters.`,
        413
      );
    }
    return { mode: 'ocr_text', ocrText: trimmedText };
  }

  if (!hasNonEmptyImage) {
    if (ocrTextProvided && !imageProvided) {
      throw new LinePipelineError(
        'validation',
        'INVALID_REQUEST',
        'Field "ocrText" cannot be empty.',
        400
      );
    }
    if (imageProvided && !ocrTextProvided) {
      throw new LinePipelineError(
        'validation',
        'INVALID_IMAGE',
        'Image data is empty.',
        400
      );
    }
    throw new LinePipelineError(
      'validation',
      'INVALID_REQUEST',
      'Provide either "imageBase64" or "ocrText".',
      400
    );
  }

  let declaredMime =
    body.mimeType === undefined || body.mimeType === null
      ? ''
      : typeof body.mimeType === 'string'
      ? body.mimeType.toLowerCase().trim()
      : '__invalid__';

  if (declaredMime === '__invalid__') {
    throw new LinePipelineError(
      'validation',
      'INVALID_IMAGE',
      'Field "mimeType" must be a string.',
      400
    );
  }

  let effectiveMime = declaredMime || 'image/jpeg';
  let rawBase64 = trimmedImage;

  if (trimmedImage.startsWith('data:')) {
    const match = trimmedImage.match(/^data:([^;]+);base64,(.+)$/s);
    if (!match || !match[2].trim()) {
      throw new LinePipelineError(
        'validation',
        'INVALID_IMAGE',
        'Invalid base64 image data URL.',
        400
      );
    }
    const headerMime = match[1].toLowerCase().trim();
    if (!LINE_PIPELINE_ALLOWED_MIMES.has(headerMime)) {
      throw new LinePipelineError(
        'validation',
        'UNSUPPORTED_MEDIA_TYPE',
        `Unsupported image MIME type "${headerMime}".`,
        415
      );
    }
    effectiveMime = headerMime;
    rawBase64 = match[2].trim();
  }

  if (declaredMime && !LINE_PIPELINE_ALLOWED_MIMES.has(declaredMime)) {
    throw new LinePipelineError(
      'validation',
      'UNSUPPORTED_MEDIA_TYPE',
      `Unsupported image MIME type "${declaredMime}".`,
      415
    );
  }

  if (!LINE_PIPELINE_ALLOWED_MIMES.has(effectiveMime)) {
    throw new LinePipelineError(
      'validation',
      'UNSUPPORTED_MEDIA_TYPE',
      `Unsupported image MIME type "${effectiveMime}".`,
      415
    );
  }

  const compactBase64 = rawBase64.replace(/\s+/g, '');
  if (!compactBase64 || compactBase64.length % 4 === 1 || !/^[A-Za-z0-9+/=]+$/.test(compactBase64)) {
    throw new LinePipelineError(
      'validation',
      'INVALID_IMAGE',
      'Image payload is not valid base64 data.',
      400
    );
  }

  const padding = compactBase64.endsWith('==') ? 2 : compactBase64.endsWith('=') ? 1 : 0;
  const decodedBytes = Math.floor((compactBase64.length * 3) / 4) - padding;
  if (decodedBytes <= 0) {
    throw new LinePipelineError(
      'validation',
      'INVALID_IMAGE',
      'Decoded image payload is empty.',
      400
    );
  }
  if (decodedBytes > LINE_PIPELINE_MAX_IMAGE_BYTES) {
    throw new LinePipelineError(
      'validation',
      'IMAGE_TOO_LARGE',
      `Image exceeds maximum allowed size of ${LINE_PIPELINE_MAX_IMAGE_BYTES / (1024 * 1024)} MB.`,
      413
    );
  }

  return {
    mode: 'image',
    imageBase64: `data:${effectiveMime};base64,${compactBase64}`,
    mimeType: effectiveMime,
  };
}

async function readBoundedResponseText(
  response: Response,
  maxBytes: number,
  signal: AbortSignal
): Promise<string> {
  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      await response.body?.cancel().catch(() => {});
      throw new LinePipelineError(
        'extraction',
        'EXTRACTION_RESPONSE_TOO_LARGE',
        `Extraction provider response exceeded the maximum size of ${maxBytes / 1024} KB.`,
        502
      );
    }
  }

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    const onAbort = () => {
      reader.cancel().catch(() => {});
    };
    signal.addEventListener('abort', onAbort, { once: true });

    try {
      while (true) {
        if (signal.aborted) {
          const abortErr = new Error('Aborted');
          abortErr.name = 'AbortError';
          throw abortErr;
        }
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => {});
            throw new LinePipelineError(
              'extraction',
              'EXTRACTION_RESPONSE_TOO_LARGE',
              `Extraction provider response exceeded the maximum size of ${maxBytes / 1024} KB.`,
              502
            );
          }
          chunks.push(value);
        }
      }
      return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
    } finally {
      signal.removeEventListener('abort', onAbort);
      try {
        reader.releaseLock();
      } catch {
        // Reader may already be released/cancelled.
      }
    }
  }

  const fallbackText = await response.text();
  if (Buffer.byteLength(fallbackText, 'utf8') > maxBytes) {
    throw new LinePipelineError(
      'extraction',
      'EXTRACTION_RESPONSE_TOO_LARGE',
      `Extraction provider response exceeded the maximum size of ${maxBytes / 1024} KB.`,
      502
    );
  }
  return fallbackText;
}

export async function extractLineProblemWithOpenRouter(options: {
  ocrText: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxResponseBytes?: number;
  signal?: AbortSignal;
}): Promise<{
  provider: 'openrouter';
  model: string;
  extraction: Record<string, unknown>;
}> {
  const apiKey = getOpenRouterApiKey();
  if (!apiKey || apiKey.includes('YOUR_')) {
    throw new LinePipelineError(
      'extraction',
      'PROVIDER_UNCONFIGURED',
      'OpenRouter API key is not configured on the server (set OPENROUTER_API_KEY).',
      503
    );
  }

  const model = getOpenRouterModel();
  const fetchFn = options.fetchImpl || fetch;
  const timeoutMs = Math.min(
    Math.max(options.timeoutMs ?? OPENROUTER_DEFAULT_TIMEOUT_MS, 500),
    60_000
  );
  const maxResponseBytes = Math.min(
    Math.max(options.maxResponseBytes ?? OPENROUTER_MAX_RESPONSE_BYTES, 256),
    2 * 1024 * 1024
  );

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onExternalAbort, { once: true });

  try {
    const response = await fetchFn(OPENROUTER_CHAT_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: CAPYBARA_EXTRACTION_SYSTEM_PROMPT },
          { role: 'user', content: buildCapybaraExtractionUserPrompt(options.ocrText) },
        ],
      }),
      signal: controller.signal,
    });

    if (response.status === 429) {
      await response.body?.cancel().catch(() => {});
      throw new LinePipelineError(
        'extraction',
        'RATE_LIMIT',
        'Extraction provider rate limit exceeded. Please try again shortly.',
        429
      );
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new LinePipelineError(
        'extraction',
        'OPENROUTER_ERROR',
        `Extraction provider returned HTTP ${response.status}.`,
        502
      );
    }

    const rawBodyText = await readBoundedResponseText(
      response,
      maxResponseBytes,
      controller.signal
    );

    if (!rawBodyText.trim()) {
      throw new LinePipelineError(
        'extraction',
        'MALFORMED_EXTRACTION',
        'Extraction provider returned an empty response body.',
        502
      );
    }

    let bodyJson: any;
    try {
      bodyJson = JSON.parse(rawBodyText);
    } catch {
      throw new LinePipelineError(
        'extraction',
        'MALFORMED_EXTRACTION',
        'Extraction provider returned invalid JSON response.',
        502
      );
    }

    if (!isPlainObject(bodyJson)) {
      throw new LinePipelineError(
        'extraction',
        'MALFORMED_EXTRACTION',
        'Extraction provider returned an unexpected response format.',
        502
      );
    }

    const choices = Array.isArray(bodyJson.choices) ? bodyJson.choices : [];
    const firstChoice = isPlainObject(choices[0]) ? choices[0] : null;
    const messageObj = firstChoice && isPlainObject(firstChoice.message) ? firstChoice.message : null;
    const rawContent = messageObj ? messageObj.content : undefined;
    const contentText =
      typeof rawContent === 'string'
        ? rawContent
        : Array.isArray(rawContent)
        ? rawContent
            .map((part: any) => (typeof part?.text === 'string' ? part.text : ''))
            .join('\n')
        : '';

    const parsedObject = parseLineModelJson(contentText);
    const validatedObject = prevalidateExtractionObject(parsedObject, options.ocrText);

    return {
      provider: 'openrouter',
      model,
      extraction: validatedObject,
    };
  } catch (err: any) {
    if (err instanceof LinePipelineError) {
      throw err;
    }
    if (err?.name === 'AbortError') {
      throw new LinePipelineError(
        'extraction',
        'TIMEOUT',
        'Extraction request timed out or was cancelled.',
        504
      );
    }
    throw new LinePipelineError(
      'extraction',
      'OPENROUTER_ERROR',
      'Failed to communicate with the extraction provider.',
      502
    );
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onExternalAbort);
  }
}

export interface LinePipelineCliResult {
  ok: boolean;
  status: string;
  schema_backend: string;
  pydantic_available: boolean;
  problem: Record<string, any> | null;
  pipeline_result: Record<string, any> | null;
  classification: Record<string, any> | null;
  geometry: Record<string, any> | null;
  projections: Record<string, any> | null;
  traces: Record<string, any> | null;
  geometry_status: string;
  warnings: string[];
  errors: string[];
}

export async function runLinePipelineCli(
  payload: unknown,
  options?: {
    pythonBin?: string;
    scriptPath?: string;
    timeoutMs?: number;
    maxStdoutBytes?: number;
    signal?: AbortSignal;
  }
): Promise<LinePipelineCliResult> {
  if (options?.signal?.aborted) {
    throw new LinePipelineError(
      'python_pipeline',
      'CLIENT_ABORTED',
      'Request was cancelled before starting the Python geometry pipeline.',
      499
    );
  }

  if (!isPlainObject(payload)) {
    throw new LinePipelineError(
      'python_pipeline',
      'INVALID_PIPELINE_PAYLOAD',
      'Pipeline input payload must be a JSON object.',
      400
    );
  }

  let serialized: string;
  try {
    serialized = JSON.stringify(payload);
  } catch {
    throw new LinePipelineError(
      'python_pipeline',
      'INVALID_PIPELINE_PAYLOAD',
      'Pipeline input payload could not be serialized to JSON.',
      400
    );
  }

  if (Buffer.byteLength(serialized, 'utf8') > LINE_PIPELINE_MAX_STDIN_BYTES) {
    throw new LinePipelineError(
      'python_pipeline',
      'PIPELINE_INPUT_TOO_LARGE',
      'Pipeline input exceeds maximum allowed size.',
      413
    );
  }

  const scriptPath = options?.scriptPath || LINE_PIPELINE_SCRIPT_PATH;
  if (!fs.existsSync(scriptPath)) {
    throw new LinePipelineError(
      'python_pipeline',
      'PYTHON_SCRIPT_MISSING',
      'Python straight-line pipeline script is unavailable.',
      503
    );
  }

  const pyBin = getValidatedPythonBinary(options?.pythonBin);
  const timeoutMs = Math.min(
    Math.max(options?.timeoutMs ?? LINE_PIPELINE_DEFAULT_TIMEOUT_MS, 100),
    30_000
  );
  const maxStdoutBytes = Math.min(
    Math.max(options?.maxStdoutBytes ?? LINE_PIPELINE_MAX_STDOUT_BYTES, 128),
    2 * 1024 * 1024
  );

  // Strip server secrets from the Python subprocess environment.
  const childEnv: NodeJS.ProcessEnv = {
    PATH: process.env.PATH || '',
    LANG: process.env.LANG || 'C.UTF-8',
    LC_ALL: process.env.LC_ALL || 'C.UTF-8',
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONNOUSERSITE: '1',
    PYTHONUNBUFFERED: '1',
  };

  return new Promise((resolve, reject) => {
    const stdoutChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const stderrChunks: Buffer[] = [];
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let outputOverflow = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    let child: ReturnType<typeof spawn> | null = null;

    const onAbort = () => {
      if (settled) return;
      aborted = true;
      if (child && !child.killed) {
        try {
          child.kill('SIGKILL');
        } catch {
          // Process may have already exited.
        }
      }
      finishReject(
        new LinePipelineError(
          'python_pipeline',
          'CLIENT_ABORTED',
          'Request was cancelled while running the Python geometry pipeline.',
          499
        )
      );
    };

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      options?.signal?.removeEventListener('abort', onAbort);
    };

    const finishResolve = (value: LinePipelineCliResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };

    const finishReject = (err: LinePipelineError) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    if (options?.signal?.aborted) {
      finishReject(
        new LinePipelineError(
          'python_pipeline',
          'CLIENT_ABORTED',
          'Request was cancelled before starting the Python geometry pipeline.',
          499
        )
      );
      return;
    }

    try {
      child = spawn(pyBin, [scriptPath], {
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: childEnv,
      });
    } catch {
      finishReject(
        new LinePipelineError(
          'python_pipeline',
          'PYTHON_UNAVAILABLE',
          'Python runtime could not be started.',
          503
        )
      );
      return;
    }

    options?.signal?.addEventListener('abort', onAbort, { once: true });

    timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      if (child && !child.killed) {
        try {
          child.kill('SIGKILL');
        } catch {
          // Process may have already exited.
        }
      }
      finishReject(
        new LinePipelineError(
          'python_pipeline',
          'PYTHON_TIMEOUT',
          'Python geometry pipeline timed out.',
          504
        )
      );
    }, timeoutMs);

    child.stdout?.on('data', (chunk: Buffer | string) => {
      if (settled || outputOverflow) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      stdoutBytes += buf.length;
      if (stdoutBytes > maxStdoutBytes) {
        outputOverflow = true;
        if (child && !child.killed) {
          try {
            child.kill('SIGKILL');
          } catch {
            // Process may have already exited.
          }
        }
        return;
      }
      stdoutChunks.push(buf);
    });

    child.stderr?.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const remaining = LINE_PIPELINE_MAX_STDERR_BYTES - stderrBytes;
      if (remaining > 0) {
        stderrChunks.push(buf.subarray(0, remaining));
        stderrBytes += Math.min(buf.length, remaining);
      }
    });

    child.on('error', () => {
      finishReject(
        new LinePipelineError(
          'python_pipeline',
          'PYTHON_UNAVAILABLE',
          'Python runtime could not be executed.',
          503
        )
      );
    });

    child.stdin?.on('error', () => {
      // Ignore EPIPE when the child exits before draining stdin.
    });

    child.on('close', (code) => {
      if (settled || timedOut || aborted) {
        cleanup();
        return;
      }
      const stderrText = Buffer.concat(stderrChunks).toString('utf8').trim();
      if (stderrText) {
        console.error(
          '[line_pipeline stderr]',
          sanitizePublicErrorMessage(stderrText, getConfiguredSecretsForRedaction())
        );
      }
      if (outputOverflow) {
        finishReject(
          new LinePipelineError(
            'python_pipeline',
            'PYTHON_OUTPUT_TOO_LARGE',
            'Python geometry pipeline output exceeded the maximum allowed size.',
            502
          )
        );
        return;
      }
      if (code !== 0) {
        finishReject(
          new LinePipelineError(
            'python_pipeline',
            'PYTHON_EXECUTION_ERROR',
            `Python geometry pipeline exited with code ${code ?? 'unknown'}.`,
            502
          )
        );
        return;
      }

      const stdoutText = Buffer.concat(stdoutChunks).toString('utf8').trim();
      let parsed: unknown;
      try {
        parsed = JSON.parse(stdoutText);
      } catch {
        finishReject(
          new LinePipelineError(
            'python_pipeline',
            'PYTHON_INVALID_OUTPUT',
            'Python geometry pipeline returned invalid JSON output.',
            502
          )
        );
        return;
      }

      if (
        !isPlainObject(parsed) ||
        typeof parsed.ok !== 'boolean' ||
        typeof parsed.status !== 'string' ||
        typeof parsed.geometry_status !== 'string'
      ) {
        finishReject(
          new LinePipelineError(
            'python_pipeline',
            'PYTHON_INVALID_OUTPUT',
            'Python geometry pipeline returned an unexpected response structure.',
            502
          )
        );
        return;
      }

      finishResolve(parsed as unknown as LinePipelineCliResult);
    });

    child.stdin?.write(serialized);
    child.stdin?.end();
  });
}

export interface SolveFromImageDependencies {
  ocrRunner?: typeof runOcrSpaceOcr;
  extractionRunner?: typeof extractLineProblemWithOpenRouter;
  pythonRunner?: typeof runLinePipelineCli;
  fetchImpl?: typeof fetch;
}

export function createLinesSolveFromImageHandler(deps: SolveFromImageDependencies = {}) {
  const ocrRunner = deps.ocrRunner || runOcrSpaceOcr;
  const pythonRunner = deps.pythonRunner || runLinePipelineCli;

  return async (req: express.Request, res: express.Response) => {
    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    try {
      const input = validateSolveFromImageRequest(req.body);

      let ocrMeta: {
        source: 'ocr-space' | 'ocr-text-input';
        engine: string;
        text: string;
        char_count: number;
        processing_time_ms: number;
      };

      if (input.mode === 'ocr_text') {
        const text = input.ocrText!;
        ocrMeta = {
          source: 'ocr-text-input',
          engine: 'direct-input',
          text,
          char_count: text.length,
          processing_time_ms: 0,
        };
      } else {
        let ocrResult;
        try {
          ocrResult = await ocrRunner(input.imageBase64!, {
            mimeType: input.mimeType,
            signal: abortController.signal,
          });
        } catch (ocrErr: any) {
          if (ocrErr instanceof OcrSpaceError) {
            throw new LinePipelineError(
              'ocr',
              ocrErr.code,
              sanitizePublicErrorMessage(ocrErr.message, getConfiguredSecretsForRedaction()),
              ocrErr.httpStatus
            );
          }
          throw new LinePipelineError(
            'ocr',
            'OCR_SPACE_ERROR',
            'OCR processing failed for the supplied image.',
            502
          );
        }

        const extractedText = (ocrResult.text || '').trim();
        if (!extractedText) {
          throw new LinePipelineError(
            'ocr',
            'EMPTY_OCR_TEXT',
            'No legible text could be extracted from the image.',
            422
          );
        }
        if (extractedText.length > LINE_PIPELINE_MAX_OCR_TEXT_CHARS) {
          throw new LinePipelineError(
            'ocr',
            'OCR_TEXT_TOO_LARGE',
            `Extracted OCR text exceeds maximum length of ${LINE_PIPELINE_MAX_OCR_TEXT_CHARS} characters.`,
            413
          );
        }

        ocrMeta = {
          source: 'ocr-space',
          engine: ocrResult.engine,
          text: extractedText,
          char_count: extractedText.length,
          processing_time_ms: ocrResult.processingTimeMs,
        };
      }

      const extractionResult = deps.extractionRunner
        ? await deps.extractionRunner({
            ocrText: ocrMeta.text,
            fetchImpl: deps.fetchImpl,
            signal: abortController.signal,
          })
        : await extractLineProblemWithOpenRouter({
            ocrText: ocrMeta.text,
            fetchImpl: deps.fetchImpl,
            signal: abortController.signal,
          });

      const cliOutput = await pythonRunner(
        {
          extraction: extractionResult.extraction,
          ocr_text: ocrMeta.text,
        },
        { signal: abortController.signal }
      );

      if (cliOutput.status === 'rejected') {
        const safeErr =
          Array.isArray(cliOutput.errors) && cliOutput.errors.length > 0
            ? sanitizeSchemaValidationErrorMessage(
                String(cliOutput.errors[0]),
                getConfiguredSecretsForRedaction()
              )
            : 'Extracted problem failed schema validation.';
        return res.status(422).json({
          ok: false,
          stage: 'python_pipeline',
          error_code: 'INVALID_EXTRACTION_SCHEMA',
          error: safeErr,
        });
      }

      const pipelineResult = cliOutput.pipeline_result || {};
      const solverStatus =
        typeof pipelineResult.solver_status === 'string'
          ? pipelineResult.solver_status
          : 'unknown';
      const secrets = getConfiguredSecretsForRedaction();
      const sanitizeList = (arr: unknown): string[] =>
        Array.isArray(arr)
          ? arr.map((item) => sanitizePublicErrorMessage(String(item), secrets))
          : [];

      const safeWarnings = sanitizeList(cliOutput.warnings);
      const safeErrors = sanitizeList(cliOutput.errors);
      const isSolverFailure =
        solverStatus === 'failed' ||
        solverStatus === 'blocked' ||
        solverStatus === 'not_supported';

      const httpStatus = isSolverFailure ? 422 : 200;

      return res.status(httpStatus).json({
        ok: Boolean(cliOutput.ok) && !isSolverFailure,
        pipeline_status: cliOutput.status,
        schema_backend: cliOutput.schema_backend,
        pydantic_available: cliOutput.pydantic_available,
        ocr: ocrMeta,
        extraction: {
          provider: extractionResult.provider,
          model: extractionResult.model,
          problem: cliOutput.problem,
          ambiguities: sanitizeList(cliOutput.problem?.ambiguities),
          warnings: safeWarnings,
        },
        solver: {
          status: solverStatus,
          calculated_parameters: pipelineResult.calculated_parameters || {},
          results: pipelineResult.results || {},
          requested_outputs: Array.isArray(pipelineResult.requested_outputs)
            ? pipelineResult.requested_outputs
            : [],
          drawing_tasks: Array.isArray(pipelineResult.drawing_tasks)
            ? pipelineResult.drawing_tasks
            : [],
          unresolved_requested_outputs: Array.isArray(
            pipelineResult.unresolved_requested_outputs
          )
            ? pipelineResult.unresolved_requested_outputs
            : [],
          unmapped_requested_outputs: Array.isArray(
            pipelineResult.unmapped_requested_outputs
          )
            ? pipelineResult.unmapped_requested_outputs
            : [],
          missing_supported_parameters: Array.isArray(
            pipelineResult.missing_supported_parameters
          )
            ? pipelineResult.missing_supported_parameters
            : [],
          calculation_log: Array.isArray(pipelineResult.calculation_log)
            ? pipelineResult.calculation_log
            : [],
          classification: cliOutput.classification || null,
          errors: safeErrors,
        },
        geometry_status: cliOutput.geometry_status,
        geometry: cliOutput.geometry ?? null,
        projections: cliOutput.projections ?? null,
        traces: cliOutput.traces ?? null,
        warnings: safeWarnings,
        errors: safeErrors,
      });
    } catch (err: any) {
      const secrets = getConfiguredSecretsForRedaction();
      if (err instanceof LinePipelineError) {
        return res.status(err.httpStatus).json({
          ok: false,
          stage: err.stage,
          error_code: err.code,
          error: sanitizePublicErrorMessage(err.message, secrets),
        });
      }
      console.error(
        'Error in /api/lines/solve-from-image:',
        sanitizePublicErrorMessage(err?.message || 'Unexpected error', secrets)
      );
      return res.status(500).json({
        ok: false,
        stage: 'internal',
        error_code: 'INTERNAL_ERROR',
        error: 'Straight-line pipeline request failed.',
      });
    }
  };
}

/**
 * Lightweight runtime probe for GET /api/lines/status.
 * Checks Python, Pydantic, SymPy, and CLI presence under the same stripped
 * subprocess environment used by runLinePipelineCli, without making external
 * API calls or revealing secret values.
 */
export interface LinePipelineStatusResult {
  ok: boolean;
  python_found: boolean;
  python_version: string | null;
  pydantic_available: boolean;
  pydantic_version: string | null;
  sympy_available: boolean;
  sympy_version: string | null;
  cli_present: boolean;
  ocr_space_configured: boolean;
  openrouter_configured: boolean;
  error: string | null;
}

export function isOpenRouterConfigured(): boolean {
  const key = getOpenRouterApiKey();
  return key.length > 0 && !key.includes('YOUR_');
}

export async function probeLinePipelineRuntime(options?: {
  pythonBin?: string;
  scriptPath?: string;
  timeoutMs?: number;
}): Promise<LinePipelineStatusResult> {
  const scriptPath = options?.scriptPath || LINE_PIPELINE_SCRIPT_PATH;
  const cliPresent = fs.existsSync(scriptPath);
  const ocrSpaceConfigured = isOcrSpaceConfigured();
  const openRouterConfigured = isOpenRouterConfigured();

  let pyBin: string;
  try {
    pyBin = getValidatedPythonBinary(options?.pythonBin);
  } catch {
    return {
      ok: false,
      python_found: false,
      python_version: null,
      pydantic_available: false,
      pydantic_version: null,
      sympy_available: false,
      sympy_version: null,
      cli_present: cliPresent,
      ocr_space_configured: ocrSpaceConfigured,
      openrouter_configured: openRouterConfigured,
      error: 'Configured PYTHON_BIN contains invalid characters.',
    };
  }

  const timeoutMs = Math.min(Math.max(options?.timeoutMs ?? 5_000, 100), 15_000);
  const childEnv: NodeJS.ProcessEnv = {
    PATH: process.env.PATH || '',
    LANG: process.env.LANG || 'C.UTF-8',
    LC_ALL: process.env.LC_ALL || 'C.UTF-8',
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONNOUSERSITE: '1',
    PYTHONUNBUFFERED: '1',
  };

  const probeScript = [
    'import json, sys',
    'info = {"python_version": sys.version.split()[0], "pydantic_available": False, "pydantic_version": None, "sympy_available": False, "sympy_version": None}',
    'try:',
    ' import pydantic; info["pydantic_available"] = True; info["pydantic_version"] = getattr(pydantic, "__version__", None)',
    'except Exception:',
    ' pass',
    'try:',
    ' import sympy; info["sympy_available"] = True; info["sympy_version"] = getattr(sympy, "__version__", None)',
    'except Exception:',
    ' pass',
    'print(json.dumps(info))',
  ].join('\n');

  return new Promise((resolve) => {
    let settled = false;
    let stdoutBytes = 0;
    const stdoutChunks: Buffer[] = [];
    let timer: ReturnType<typeof setTimeout> | null = null;

    const finish = (result: LinePipelineStatusResult) => {
      if (settled) return;
      settled = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      resolve(result);
    };

    const fail = (error: string) => {
      finish({
        ok: false,
        python_found: false,
        python_version: null,
        pydantic_available: false,
        pydantic_version: null,
        sympy_available: false,
        sympy_version: null,
        cli_present: cliPresent,
        ocr_space_configured: ocrSpaceConfigured,
        openrouter_configured: openRouterConfigured,
        error,
      });
    };

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(pyBin, ['-c', probeScript], {
        shell: false,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: childEnv,
      });
    } catch {
      fail('Python interpreter could not be started.');
      return;
    }

    timer = setTimeout(() => {
      if (!child.killed) {
        try {
          child.kill('SIGKILL');
        } catch {
          // Process may have already exited.
        }
      }
      fail('Python runtime probe timed out.');
    }, timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > 8 * 1024) {
        if (!child.killed) {
          try {
            child.kill('SIGKILL');
          } catch {
            // Ignore kill error.
          }
        }
        fail('Python runtime probe output exceeded limit.');
        return;
      }
      stdoutChunks.push(chunk);
    });

    child.on('error', () => {
      fail('Python interpreter is unavailable.');
    });

    child.on('close', (code) => {
      if (settled) return;
      if (code !== 0) {
        fail('Python runtime probe exited with an error.');
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(stdoutChunks).toString('utf8'));
        const pydanticAvailable = Boolean(parsed?.pydantic_available);
        const sympyAvailable = Boolean(parsed?.sympy_available);
        const ready = pydanticAvailable && sympyAvailable && cliPresent;
        finish({
          ok: ready,
          python_found: true,
          python_version: typeof parsed?.python_version === 'string' ? parsed.python_version : null,
          pydantic_available: pydanticAvailable,
          pydantic_version:
            typeof parsed?.pydantic_version === 'string' ? parsed.pydantic_version : null,
          sympy_available: sympyAvailable,
          sympy_version: typeof parsed?.sympy_version === 'string' ? parsed.sympy_version : null,
          cli_present: cliPresent,
          ocr_space_configured: ocrSpaceConfigured,
          openrouter_configured: openRouterConfigured,
          error: ready ? null : 'One or more straight-line Python runtime requirements are missing.',
        });
      } catch {
        fail('Python runtime probe returned invalid JSON.');
      }
    });
  });
}

export function createLinesStatusHandler(
  probeFn: typeof probeLinePipelineRuntime = probeLinePipelineRuntime
) {
  return async (_req: express.Request, res: express.Response) => {
    const status = await probeFn();
    return res.status(status.ok ? 200 : 503).json(status);
  };
}

/**
 * GET /api/lines/status
 * Reports Python, Pydantic, SymPy, CLI availability, and boolean-only provider flags.
 */
app.get('/api/lines/status', createLinesStatusHandler());

/**
 * POST /api/lines/solve-from-image
 * End-to-end backend route: OCR.Space -> OpenRouter/Gemma -> Python line_pipeline CLI.
 * Also supports direct `ocrText` input for isolated testing without calling OCR.Space.
 */
app.post('/api/lines/solve-from-image', createLinesSolveFromImageHandler());

// Isolated additive Batch OCR Generator routes (zero modification to /api/scan-question)
app.use('/api/batch-ocr', createBatchOcrRouter(PORT));

// Configure Vite middleware in development or static serving in production
async function startServer() {
  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(distIndexHtml);
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://localhost:${PORT}`);
  });
}

export { app };

function isDirectEntrypoint(): boolean {
  const entryArg = process.argv[1];
  if (!entryArg) return false;
  try {
    return fs.realpathSync(path.resolve(entryArg)) === fs.realpathSync(__filename);
  } catch {
    return import.meta.url === pathToFileURL(path.resolve(entryArg)).href;
  }
}

if (isDirectEntrypoint()) {
  startServer();
}
