/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SOLVER_SCRIPT_PATH = path.resolve(__dirname, '../python/sympy_solver.py');

const MAX_STDIN_BYTES = 200 * 1024;
const MAX_STDOUT_BYTES = 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 8000;

export type SymPySolverStatus =
  | 'solved'
  | 'rejected'
  | 'unsupported'
  | 'inconsistent'
  | 'underdetermined'
  | 'runtime_unavailable'
  | 'error';

export interface SymPySolverResponse {
  status: SymPySolverStatus;
  problem_type: string;
  engine?: {
    runtime: string;
    python_version?: string;
    sympy_available: boolean;
    sympy_version?: string | null;
  };
  input_parameters: Record<string, any>;
  calculated_parameters: Record<string, any>;
  equations_used: string[];
  consistency_checks: Array<{
    code: string;
    severity: 'pass' | 'warning' | 'error';
    message: string;
    equation?: string;
    residual?: number;
  }>;
  unresolved_parameters: string[];
  warnings: string[];
  errors: string[];
  ready_for_geometry: boolean;
  hosting_options?: string[];
}

function getPythonBinary(): string {
  const configured = (process.env.PYTHON_BIN || '').trim();
  if (configured && /^[a-zA-Z0-9._\-/]+$/.test(configured)) {
    return configured;
  }
  return 'python3';
}

function makeRejected(message: string, problemType = 'UNKNOWN'): SymPySolverResponse {
  return {
    status: 'rejected',
    problem_type: problemType,
    input_parameters: {},
    calculated_parameters: {},
    equations_used: [],
    consistency_checks: [],
    unresolved_parameters: [],
    warnings: [],
    errors: [message],
    ready_for_geometry: false,
  };
}

/**
 * Checks whether the current Python runtime has SymPy available without
 * installing anything or falling back to JavaScript math.
 */
export async function probeSymPyRuntime(): Promise<{
  python_found: boolean;
  python_version: string | null;
  sympy_available: boolean;
  sympy_version: string | null;
  error: string | null;
}> {
  const pyBin = getPythonBinary();
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;

    const finish = (res: {
      python_found: boolean;
      python_version: string | null;
      sympy_available: boolean;
      sympy_version: string | null;
      error: string | null;
    }) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };

    try {
      const child = spawn(
        pyBin,
        [
          '-c',
          'import json, sys; info={"python_version": sys.version.split()[0], "sympy_available": False, "sympy_version": None, "error": None}\ntry:\n import sympy; info["sympy_available"]=True; info["sympy_version"]=getattr(sympy,"__version__",None)\nexcept Exception as e:\n info["error"]=str(e)\nprint(json.dumps(info))',
        ],
        { shell: false, stdio: ['ignore', 'pipe', 'pipe'] }
      );

      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        finish({
          python_found: false,
          python_version: null,
          sympy_available: false,
          sympy_version: null,
          error: 'Python runtime probe timed out.',
        });
      }, 4000);

      child.stdout.on('data', (chunk) => {
        if (stdout.length < 8192) stdout += String(chunk);
      });
      child.stderr.on('data', (chunk) => {
        if (stderr.length < 8192) stderr += String(chunk);
      });
      child.on('error', (err) => {
        clearTimeout(timer);
        finish({
          python_found: false,
          python_version: null,
          sympy_available: false,
          sympy_version: null,
          error: err.message,
        });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code !== 0) {
          finish({
            python_found: false,
            python_version: null,
            sympy_available: false,
            sympy_version: null,
            error: stderr.trim() || `Python exited with code ${code}`,
          });
          return;
        }
        try {
          const parsed = JSON.parse(stdout.trim());
          finish({
            python_found: true,
            python_version: parsed.python_version || null,
            sympy_available: Boolean(parsed.sympy_available),
            sympy_version: parsed.sympy_version || null,
            error: parsed.error || null,
          });
        } catch {
          finish({
            python_found: true,
            python_version: null,
            sympy_available: false,
            sympy_version: null,
            error: 'Failed to parse Python probe output.',
          });
        }
      });
    } catch (err: any) {
      finish({
        python_found: false,
        python_version: null,
        sympy_available: false,
        sympy_version: null,
        error: err?.message || 'Unable to spawn Python process.',
      });
    }
  });
}

/**
 * Executes python/sympy_solver.py with strict JSON stdin/stdout contract,
 * zero shell interpolation, strict schema gate, and explicit timeout.
 * Never silently falls back to JavaScript math if Python or SymPy is absent.
 */
export async function runSymPySolver(
  payload: unknown,
  options?: { timeoutMs?: number; pythonBin?: string }
): Promise<{ httpStatus: number; result: SymPySolverResponse }> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {
      httpStatus: 400,
      result: makeRejected('Malformed payload: expected a JSON object with solver_schema and validation.'),
    };
  }

  let serialized: string;
  try {
    serialized = JSON.stringify(payload);
  } catch {
    return {
      httpStatus: 400,
      result: makeRejected('Payload could not be serialized to valid JSON.'),
    };
  }

  if (Buffer.byteLength(serialized, 'utf8') > MAX_STDIN_BYTES) {
    return {
      httpStatus: 413,
      result: makeRejected(`Payload exceeds maximum allowed size (${MAX_STDIN_BYTES / 1024} KB).`),
    };
  }

  // Node-side gate fast-fail (mirrored inside python/sympy_solver.py)
  const record = payload as Record<string, any>;
  if (!record.validation || typeof record.validation !== 'object') {
    return {
      httpStatus: 422,
      result: makeRejected(
        'Missing validation object. Solver gate requires validation.ready_for_solver === true.'
      ),
    };
  }
  if (record.validation.ready_for_solver !== true) {
    const pt =
      record.solver_schema && typeof record.solver_schema.object_type === 'string'
        ? record.solver_schema.object_type
        : 'UNKNOWN';
    return {
      httpStatus: 422,
      result: {
        ...makeRejected('Solver gate blocked calculation: validation.ready_for_solver is not true.', pt),
        warnings: Array.isArray(record.validation.warnings)
          ? record.validation.warnings.map(String)
          : [],
      },
    };
  }

  if (!fs.existsSync(SOLVER_SCRIPT_PATH)) {
    return {
      httpStatus: 503,
      result: {
        status: 'runtime_unavailable',
        problem_type: String(record.solver_schema?.object_type || 'UNKNOWN'),
        input_parameters: {},
        calculated_parameters: {},
        equations_used: [],
        consistency_checks: [],
        unresolved_parameters: [],
        warnings: [],
        errors: ['Python solver script python/sympy_solver.py was not found.'],
        ready_for_geometry: false,
      },
    };
  }

  const pyBin = options?.pythonBin || getPythonBinary();
  const timeoutMs = Math.min(Math.max(options?.timeoutMs ?? DEFAULT_TIMEOUT_MS, 1000), 20000);

  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let outputOverflow = false;

    const finish = (httpStatus: number, result: SymPySolverResponse) => {
      if (settled) return;
      settled = true;
      resolve({ httpStatus, result });
    };

    try {
      const child = spawn(pyBin, [SOLVER_SCRIPT_PATH], {
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        finish(504, {
          status: 'error',
          problem_type: String(record.solver_schema?.object_type || 'UNKNOWN'),
          input_parameters: {},
          calculated_parameters: {},
          equations_used: [],
          consistency_checks: [],
          unresolved_parameters: [],
          warnings: [],
          errors: [`Python SymPy solver timed out after ${timeoutMs} ms.`],
          ready_for_geometry: false,
        });
      }, timeoutMs);

      child.stdout.on('data', (chunk) => {
        if (stdout.length + chunk.length > MAX_STDOUT_BYTES) {
          outputOverflow = true;
          child.kill('SIGKILL');
          return;
        }
        stdout += String(chunk);
      });

      child.stderr.on('data', (chunk) => {
        if (stderr.length < 4096) stderr += String(chunk);
      });

      child.on('error', (err) => {
        clearTimeout(timer);
        finish(503, {
          status: 'runtime_unavailable',
          problem_type: String(record.solver_schema?.object_type || 'UNKNOWN'),
          input_parameters: {},
          calculated_parameters: {},
          equations_used: [],
          consistency_checks: [],
          unresolved_parameters: [],
          warnings: [],
          errors: [`Python runtime (${pyBin}) could not be executed: ${err.message}`],
          ready_for_geometry: false,
          hosting_options: [
            'Deploy python/sympy_solver.py in a Python + SymPy container/microservice (e.g., Render Python Web Service or Cloud Run with python/requirements.txt).',
            'Or execute python/sympy_solver.py in-browser via Pyodide WebAssembly (micropip install sympy) with zero local installation.',
          ],
        });
      });

      child.on('close', (code) => {
        clearTimeout(timer);
        if (outputOverflow) {
          finish(502, {
            status: 'error',
            problem_type: String(record.solver_schema?.object_type || 'UNKNOWN'),
            input_parameters: {},
            calculated_parameters: {},
            equations_used: [],
            consistency_checks: [],
            unresolved_parameters: [],
            warnings: [],
            errors: ['Python solver output exceeded maximum allowed buffer size.'],
            ready_for_geometry: false,
          });
          return;
        }
        if (code !== 0) {
          finish(502, {
            status: 'error',
            problem_type: String(record.solver_schema?.object_type || 'UNKNOWN'),
            input_parameters: {},
            calculated_parameters: {},
            equations_used: [],
            consistency_checks: [],
            unresolved_parameters: [],
            warnings: [],
            errors: [stderr.trim() || `Python solver exited with code ${code}.`],
            ready_for_geometry: false,
          });
          return;
        }

        try {
          const parsed = JSON.parse(stdout.trim()) as SymPySolverResponse;
          let httpStatus = 200;
          if (parsed.status === 'runtime_unavailable') {
            httpStatus = 503;
            parsed.hosting_options = [
              'Deploy python/sympy_solver.py in a hosted Python + SymPy service (e.g., Cloud Run / Render Python service using python/requirements.txt).',
              'Or load python/sympy_solver.py in the browser via Pyodide (WebAssembly Python + SymPy) with no local installation.',
            ];
          } else if (parsed.status === 'rejected' || parsed.status === 'unsupported') {
            httpStatus = 422;
          } else if (parsed.status === 'inconsistent') {
            httpStatus = 422;
          } else if (parsed.status === 'error') {
            httpStatus = 500;
          }
          finish(httpStatus, parsed);
        } catch {
          finish(502, {
            status: 'error',
            problem_type: String(record.solver_schema?.object_type || 'UNKNOWN'),
            input_parameters: {},
            calculated_parameters: {},
            equations_used: [],
            consistency_checks: [],
            unresolved_parameters: [],
            warnings: [],
            errors: ['Python solver returned malformed JSON output.'],
            ready_for_geometry: false,
          });
        }
      });

      child.stdin.write(serialized);
      child.stdin.end();
    } catch (err: any) {
      finish(500, {
        status: 'error',
        problem_type: String(record.solver_schema?.object_type || 'UNKNOWN'),
        input_parameters: {},
        calculated_parameters: {},
        equations_used: [],
        consistency_checks: [],
        unresolved_parameters: [],
        warnings: [],
        errors: [err?.message || 'Unexpected error executing Python SymPy bridge.'],
        ready_for_geometry: false,
      });
    }
  });
}
