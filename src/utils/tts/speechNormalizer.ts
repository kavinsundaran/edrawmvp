/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * SpeechTextNormalizer: Transforms mathematical symbols, engineering units, abbreviations,
 * and Greek letters into natural speech-friendly equivalents while keeping original text untouched.
 */
export interface NormalizationResult {
  speechText: string;
  originalText: string;
  substitutions: Array<{ original: string; spoken: string }>;
}

export function normalizeTextForSpeech(text: string): NormalizationResult {
  const original = text || '';
  let speech = original;
  const substitutions: Array<{ original: string; spoken: string }> = [];

  const addSub = (orig: string, spoken: string) => {
    substitutions.push({ original: orig, spoken });
  };

  // 1. Greek symbols
  speech = speech.replace(/\b[θθ]\b/g, (m) => {
    addSub(m, 'theta');
    return 'theta';
  });
  speech = speech.replace(/\b[φφ]\b/g, (m) => {
    addSub(m, 'phi');
    return 'phi';
  });
  speech = speech.replace(/\b[αα]\b/g, (m) => {
    addSub(m, 'alpha');
    return 'alpha';
  });
  speech = speech.replace(/\b[ββ]\b/g, (m) => {
    addSub(m, 'beta');
    return 'beta';
  });
  speech = speech.replace(/\b[ππ]\b/g, (m) => {
    addSub(m, 'pi');
    return 'pi';
  });

  // 2. Degrees and angles (e.g. 30°, 30 deg, 30 degrees)
  speech = speech.replace(/(\d+(?:\.\d+)?)\s*(?:°|deg(?:rees?)?)\b/gi, (m, g1) => {
    const spoken = `${g1} degrees`;
    addSub(m, spoken);
    return spoken;
  });

  // 3. Units (mm, cm, m)
  speech = speech.replace(/(\d+(?:\.\d+)?)\s*mm\b/gi, (m, g1) => {
    const spoken = `${g1} millimeters`;
    addSub(m, spoken);
    return spoken;
  });
  speech = speech.replace(/(\d+(?:\.\d+)?)\s*cm\b/gi, (m, g1) => {
    const spoken = `${g1} centimeters`;
    addSub(m, spoken);
    return spoken;
  });
  speech = speech.replace(/(\d+(?:\.\d+)?)\s*m\b/gi, (m, g1) => {
    const spoken = `${g1} meters`;
    addSub(m, spoken);
    return spoken;
  });

  // 4. Superscripts and powers (x², y³, squared, cubed)
  speech = speech.replace(/([a-zA-Z0-9\)])²/g, (m, g1) => {
    const spoken = `${g1} squared`;
    addSub(m, spoken);
    return spoken;
  });
  speech = speech.replace(/([a-zA-Z0-9\)])³/g, (m, g1) => {
    const spoken = `${g1} cubed`;
    addSub(m, spoken);
    return spoken;
  });

  // 5. Square root symbols (√25 -> square root of 25)
  speech = speech.replace(/√\s*(\d+(?:\.\d+)?)/g, (m, g1) => {
    const spoken = `square root of ${g1}`;
    addSub(m, spoken);
    return spoken;
  });

  // 6. Engineering planes and references (HP, VP, XY, FV, TV, TL)
  speech = speech.replace(/\bHP\b/g, (m) => {
    addSub(m, 'Horizontal Plane');
    return 'Horizontal Plane';
  });
  speech = speech.replace(/\bVP\b/g, (m) => {
    addSub(m, 'Vertical Plane');
    return 'Vertical Plane';
  });
  speech = speech.replace(/\bXY\b/g, (m) => {
    addSub(m, 'reference line X Y');
    return 'reference line X Y';
  });
  speech = speech.replace(/\bFV\b/g, (m) => {
    addSub(m, 'Front View');
    return 'Front View';
  });
  speech = speech.replace(/\bTV\b/g, (m) => {
    addSub(m, 'Top View');
    return 'Top View';
  });
  speech = speech.replace(/\bTL\b/g, (m) => {
    addSub(m, 'True Length');
    return 'True Length';
  });
  speech = speech.replace(/\bHT\b/g, (m) => {
    addSub(m, 'Horizontal Trace');
    return 'Horizontal Trace';
  });
  speech = speech.replace(/\bVT\b/g, (m) => {
    addSub(m, 'Vertical Trace');
    return 'Vertical Trace';
  });

  // 7. Clean up markdown or excess punctuation for speech pacing
  speech = speech
    .replace(/#{1,6}\s+/g, '') // remove markdown headers
    .replace(/[*_`]/g, '') // remove markdown bold/italics/code
    .replace(/\s+/g, ' ')
    .trim();

  return {
    speechText: speech,
    originalText: original,
    substitutions,
  };
}

/**
 * Intelligent text chunking for long explanations into speech-safe segments (under ~450 chars each).
 */
export function chunkTextForSpeech(text: string, maxChunkLength: number = 400): string[] {
  const normalized = normalizeTextForSpeech(text).speechText;
  if (!normalized) return [];

  if (normalized.length <= maxChunkLength) {
    return [normalized];
  }

  // Split by paragraph first
  const paragraphs = normalized.split(/\n+/);
  const chunks: string[] = [];

  for (const p of paragraphs) {
    if (p.length <= maxChunkLength) {
      chunks.push(p);
    } else {
      // Split by sentences (. ! ?)
      const sentences = p.match(/[^.!?]+[.!?]+(\s|$)/g) || [p];
      let currentChunk = '';
      for (const s of sentences) {
        if ((currentChunk + s).length <= maxChunkLength) {
          currentChunk += s;
        } else {
          if (currentChunk.trim()) {
            chunks.push(currentChunk.trim());
          }
          currentChunk = s;
        }
      }
      if (currentChunk.trim()) {
        chunks.push(currentChunk.trim());
      }
    }
  }

  return chunks.length > 0 ? chunks : [normalized];
}
