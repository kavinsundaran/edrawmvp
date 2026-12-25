/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export const BATCH_OCR_SCHEMA_VERSION = '1.0' as const;

export type FieldExtractionStatus =
  | 'extracted'
  | 'not_extracted'
  | 'missing'
  | 'unreadable'
  | 'ambiguous'
  | 'not_applicable'
  | 'user_confirmed';

export type ObservationOrigin =
  | 'visual_observation'
  | 'inferred_notation'
  | 'engineering_rule'
  | 'user_confirmed';

export type CanonicalUnit = 'mm' | 'cm' | 'm' | 'in' | 'deg' | 'rad' | 'unknown';

export type BatchProcessingStatus =
  | 'queued'
  | 'processing'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type BatchValidationStatus =
  | 'queued'
  | 'processing'
  | 'validated'
  | 'needs_review'
  | 'failed';

export type BatchReviewStatus = 'pending' | 'confirmed' | 'corrected' | 'rejected';

export type BatchProviderId =
  | 'gemini_interactions'
  | 'tesseract_local'
  | 'existing_scan_adapter'
  | 'ollama_glm_ocr';

export type BatchOperatingMode = 'standard' | 'accuracy';

export type EngineeringObjectType = 'LINE' | 'PLANE' | 'POINT' | 'SOLID' | 'UNKNOWN';

export interface CropRegion {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
  width: number; // normalized 0..1
  height: number; // normalized 0..1
}

export interface EvidenceRegion {
  id: string;
  label?: string;
  bbox_normalized?: CropRegion;
  raw_text?: string;
  source: 'original' | 'preprocessed' | 'crop';
}

export interface ExtractedField<T> {
  value: T | null;
  raw_text: string | null;
  evidence_regions: EvidenceRegion[];
  status: FieldExtractionStatus;
  origin: ObservationOrigin;
}

export interface TypedDimension {
  id: string;
  label: string;
  raw_text: string | null;
  value: number | null;
  unit: CanonicalUnit;
  evidence_regions: EvidenceRegion[];
  status: FieldExtractionStatus;
  origin: ObservationOrigin;
}

export interface TypedAngle {
  id: string;
  label: string;
  reference_plane: 'HP' | 'VP' | 'XY' | 'AIP' | 'AVP' | 'UNKNOWN';
  angle_type: 'true' | 'apparent' | 'unknown';
  raw_text: string | null;
  value_deg: number | null;
  evidence_regions: EvidenceRegion[];
  status: FieldExtractionStatus;
  origin: ObservationOrigin;
}

export interface ExtractedSymbol {
  id: string;
  raw_symbol: string;
  literal_meaning: string | null;
  inferred_meaning: string | null;
  status: FieldExtractionStatus;
  origin: ObservationOrigin;
  evidence_regions: EvidenceRegion[];
}

export interface ProjectionInfoItem {
  id: string;
  category:
    | 'projection_method'
    | 'reference_plane'
    | 'orientation'
    | 'resting_condition'
    | 'trace'
    | 'quadrant'
    | 'other';
  raw_text: string;
  normalized_value: string | null;
  status: FieldExtractionStatus;
  origin: ObservationOrigin;
  evidence_regions: EvidenceRegion[];
}

export interface GeometricConstraintItem {
  id: string;
  description: string;
  raw_text: string | null;
  status: FieldExtractionStatus;
  origin: ObservationOrigin;
}

export interface EngineeringCheck {
  code: string;
  severity: 'pass' | 'warning' | 'error';
  message: string;
  rule: string;
  field_refs: string[];
}

export interface FieldDisagreement {
  field_path: string;
  primary_provider: BatchProviderId;
  primary_value: string;
  secondary_provider: BatchProviderId;
  secondary_value: string;
  resolved: boolean;
  resolution_note: string | null;
}

export interface UserCorrection {
  id: string;
  field_path: string;
  original_value: unknown;
  new_value: unknown;
  corrected_at: string;
  note?: string;
}

export interface PreprocessingConfig {
  enabled: boolean;
  rotation_deg: number; // 0, 90, 180, 270 or fine deskew angle
  contrast_enhance: boolean;
  contrast_factor: number; // 1.0..2.2
  noise_reduction: boolean;
  adaptive_threshold: boolean;
  threshold_bias: number; // 0..30
  crop_region: CropRegion | null;
  grayscale?: boolean;
  upscale_min_height?: number; // e.g., 900px — upscales tiny low-res photos up to 2x
  enhance_colored_ink?: boolean; // boosts blue/colored pen ink against uneven paper background
}

export interface PreprocessingRecord {
  operations: string[];
  parameters: PreprocessingConfig;
  used_preprocessed: boolean;
}

export interface BatchSourceMeta {
  filename: string;
  mime_type: string;
  file_size_bytes: number;
  width_px: number | null;
  height_px: number | null;
  image_hash: string;
  page_number: number | null;
  crop_region: CropRegion | null;
  is_duplicate: boolean;
  duplicate_of_question_id: string | null;
  duplicate_disposition: 'none' | 'keep_separate' | 'marked_duplicate';
  source_pdf_filename?: string | null;
  source_pdf_total_pages?: number | null;
}

export interface BatchOcrDiagnostics {
  engine_version?: string;
  optimizer_enabled?: boolean;
  psm_used?: number;
  psm_label?: string;
  oem_used?: number;
  dpi_used?: string;
  confidence?: number;
  word_count?: number;
  candidates?: Array<{
    psm: number;
    psm_label: string;
    dpi: string;
    char_count: number;
    word_count: number;
    mean_word_confidence: number;
    page_confidence: number;
    eng_token_hits: number;
    score: number;
    latency_ms: number;
    selected: boolean;
    rejected_reason?: string;
  }>;
}

export interface BatchDomainAnalysisSummary {
  topic_detected: 'STRAIGHT_LINE' | 'PLANE' | 'POINT' | 'UNKNOWN';
  status: 'RESOLVED' | 'AMBIGUOUS' | 'INCONSISTENT' | 'UNDERDETERMINED' | 'NEEDS_CLARIFICATION';
  raw_text: string;
  normalized_text: string;
  suspicious_tokens: Array<{
    raw: string;
    category: string;
    message: string;
    candidates: string[];
    severity: 'warning' | 'critical';
  }>;
  proposed_corrections: Array<{
    raw: string;
    proposed: string;
    reason: string;
    status: 'applied_safe' | 'needs_visual_check';
  }>;
  ambiguities: string[];
  clarification_prompts: string[];
  math_valid: boolean;
  math_issues: Array<{
    code: string;
    severity: 'pass' | 'warning' | 'error';
    message: string;
    formula?: string;
  }>;
  summary: string;
}

export interface BatchExtractionPayload {
  question_number: ExtractedField<string>;
  question_text: ExtractedField<string>;
  object_type: EngineeringObjectType;
  object_name: ExtractedField<string>;
  dimensions: TypedDimension[];
  angles: TypedAngle[];
  symbols: ExtractedSymbol[];
  projection_information: ProjectionInfoItem[];
  geometric_constraints: GeometricConstraintItem[];
  required_task: ExtractedField<string>;
  missing_information: string[];
  /**
   * Preserves the exact single-question OCR (/api/scan-question) solver output
   * so Batch OCR reproduces single-question accuracy and geometry bit-for-bit.
   */
  single_ocr_solution?: {
    topic?: 'LINE' | 'PLANE' | 'POINT';
    source?: string;
    raw_text?: string;
    validation_status?: string;
    computed_line?: Record<string, any> | null;
  } | null;
  /** Optional real OCR diagnostics (confidence, PSM used, multi-PSM candidates). */
  ocr_diagnostics?: BatchOcrDiagnostics | null;
  /** Optional downstream straight-line domain interpretation & ambiguity ledger. */
  domain_analysis?: BatchDomainAnalysisSummary | null;
}

export interface BatchOcrRecord {
  schema_version: typeof BATCH_OCR_SCHEMA_VERSION;
  batch_id: string;
  owner_uid: string;
  question_id: string;
  source: BatchSourceMeta;
  preprocessing: PreprocessingRecord;
  extraction: BatchExtractionPayload;
  validation: {
    schema_valid: boolean;
    schema_errors: string[];
    engineering_checks: EngineeringCheck[];
    field_disagreements: FieldDisagreement[];
    warnings: string[];
    overall_status: BatchValidationStatus;
  };
  processing: {
    provider: BatchProviderId | null;
    secondary_provider: BatchProviderId | null;
    model: string | null;
    operating_mode: BatchOperatingMode;
    attempt_count: number;
    max_attempts: number;
    latency_ms: number | null;
    error_code: string | null;
    error_message: string | null;
    started_at: string | null;
    completed_at: string | null;
    status: BatchProcessingStatus;
  };
  review: {
    required: boolean;
    review_status: BatchReviewStatus;
    corrected_by_user: boolean;
    original_model_snapshot: BatchExtractionPayload | null;
    corrections: UserCorrection[];
    reviewed_at: string | null;
    reviewer_note: string | null;
  };
  created_at: string;
  updated_at: string;
}

export interface BatchReviewThresholds {
  require_review_on_missing_dimensions: boolean;
  require_review_on_missing_units: boolean;
  require_review_on_any_warning: boolean;
  require_review_on_inferred_symbols: boolean;
  require_review_on_disagreement: boolean;
}

export interface BatchSettings {
  primary_provider: BatchProviderId;
  secondary_provider: BatchProviderId | null;
  operating_mode: BatchOperatingMode;
  gemini_model: string;
  concurrency: number;
  max_retries: number;
  base_backoff_ms: number;
  timeout_ms: number;
  min_interval_ms: number;
  max_file_size_mb: number;
  max_batch_size: number;
  retention_days: number;
  preprocessing: PreprocessingConfig;
  review_thresholds: BatchReviewThresholds;
}

export interface BatchJob {
  batch_id: string;
  owner_uid: string;
  name: string;
  status: 'idle' | 'running' | 'paused' | 'cancelled' | 'completed';
  question_ids: string[];
  settings: BatchSettings;
  created_at: string;
  updated_at: string;
}

export interface BatchCounts {
  total: number;
  queued: number;
  processing: number;
  validated: number;
  needs_review: number;
  failed: number;
  invariant_ok: boolean;
}

export interface ProviderCapabilityMatrix {
  id: BatchProviderId;
  label: string;
  description: string;
  configured: boolean;
  status_reason: string;
  default_model: string | null;
  supported_models: string[];
  capabilities: {
    structuredJson: boolean;
    multiImageSingleRequest: boolean;
    confidenceScores: boolean;
    concurrentInference: boolean;
    batchApi: boolean;
    fineTuning: boolean;
    boundingBoxes: boolean;
  };
}

export interface GroundTruthAnnotation {
  id: string;
  owner_uid: string;
  batch_id: string;
  question_id: string;
  expected_question_text: string;
  expected_object_type: EngineeringObjectType;
  expected_dimensions: Array<{ label: string; value: number; unit: CanonicalUnit }>;
  expected_angles: Array<{ label: string; value_deg: number; reference_plane?: string }>;
  expected_symbols: string[];
  expected_has_ambiguity: boolean;
  image_quality: 'clean' | 'rotated' | 'blurred' | 'low_res' | 'handwritten' | 'unknown';
  annotated_at: string;
}

export interface BatchEvaluationMetrics {
  annotated_count: number;
  char_error_rate: number | null;
  numeric_exact_match_rate: number | null;
  dimension_accuracy: number | null;
  angle_accuracy: number | null;
  symbol_accuracy: number | null;
  complete_question_accuracy: number | null;
  false_acceptance_rate: number | null;
  ambiguity_detection_recall: number | null;
  manual_review_rate: number | null;
  latency_mean_ms: number | null;
  latency_median_ms: number | null;
  latency_p95_ms: number | null;
  breakdown_by_provider: Array<{
    provider: string;
    count: number;
    cer: number | null;
    numeric_exact_match: number | null;
    review_rate: number;
    mean_latency_ms: number | null;
  }>;
  breakdown_by_quality: Array<{
    quality: string;
    count: number;
    cer: number | null;
    numeric_exact_match: number | null;
  }>;
  notes: string[];
}

export interface DuplicateCandidate {
  filename: string;
  image_hash: string;
  matches_question_id?: string;
  matches_filename?: string;
}

export const DEFAULT_PREPROCESSING_CONFIG: PreprocessingConfig = {
  enabled: false,
  rotation_deg: 0,
  contrast_enhance: false,
  contrast_factor: 1.25,
  noise_reduction: false,
  adaptive_threshold: false,
  threshold_bias: 10,
  crop_region: null,
};

export const DEFAULT_BATCH_SETTINGS: BatchSettings = {
  primary_provider: 'existing_scan_adapter',
  secondary_provider: 'gemini_interactions',
  operating_mode: 'standard',
  gemini_model: 'gemini-helium',
  concurrency: 1,
  max_retries: 2,
  base_backoff_ms: 800,
  timeout_ms: 30000,
  min_interval_ms: 250,
  max_file_size_mb: 15,
  max_batch_size: 100,
  retention_days: 30,
  preprocessing: { ...DEFAULT_PREPROCESSING_CONFIG },
  review_thresholds: {
    require_review_on_missing_dimensions: true,
    require_review_on_missing_units: true,
    require_review_on_any_warning: true,
    require_review_on_inferred_symbols: false,
    require_review_on_disagreement: true,
  },
};
