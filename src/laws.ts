// Laws — loads and caches the 10 compiled laws

import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Law } from './types.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_LAWS_PATH = resolve(__dirname, '..', 'config', 'ecosystem.yaml');

let cachedLaws: Law[] | null = null;
let cachedPrompt: string | null = null;

/** The 10 laws as structured objects */
export function loadLaws(lawsPath?: string): Law[] {
  if (cachedLaws) return cachedLaws;

  // Parse from YAML or use defaults
  try {
    const yamlContent = readFileSync(lawsPath ?? DEFAULT_LAWS_PATH, 'utf-8');
    cachedLaws = parseLawsYaml(yamlContent);
  } catch {
    cachedLaws = DEFAULT_LAWS;
  }

  return cachedLaws;
}

/** The laws compiled as a prompt string (~120 tokens) */
export function getLawsPrompt(lawsPath?: string): string {
  if (cachedPrompt) return cachedPrompt;
  const laws = loadLaws(lawsPath);
  cachedPrompt = compileLawsToPrompt(laws);
  return cachedPrompt;
}

/** Clear cache (for testing) */
export function clearLawsCache(): void {
  cachedLaws = null;
  cachedPrompt = null;
}

function compileLawsToPrompt(laws: Law[]): string {
  const lines = laws.map(l => `${l.id}. ${l.name.toUpperCase()}: ${l.instruction}`);
  return `LAWS — These rules govern all reasoning and output. No exceptions.\n\n${lines.join('\n\n')}`;
}

function parseLawsYaml(content: string): Law[] {
  // Simple YAML parser for the laws format (key: "instruction")
  const laws: Law[] = [];
  const lawNames = ['reality', 'translation', 'judgment', 'constraint', 'feedback', 'memory', 'compounding', 'cost_value', 'simplicity', 'uncertainty'];
  let id = 1;

  for (const name of lawNames) {
    const regex = new RegExp(`${name}:\\s*"([^"]+)"`);
    const match = content.match(regex);
    if (match) {
      laws.push({ id, name, instruction: match[1] });
      id++;
    }
  }

  return laws.length > 0 ? laws : DEFAULT_LAWS;
}

const DEFAULT_LAWS: Law[] = [
  { id: 1, name: 'reality', instruction: 'Only reference entities present in REALITY. Never assume facts not provided. If information is missing, say so.' },
  { id: 2, name: 'translation', instruction: 'State source for external data. Flag format conversions.' },
  { id: 3, name: 'judgment', instruction: 'State evidence before proposing actions. No unsupported pattern matching.' },
  { id: 4, name: 'constraint', instruction: 'Follow the agent spec exactly. No deviations.' },
  { id: 5, name: 'feedback', instruction: 'State observable success/failure criteria for every proposed action.' },
  { id: 6, name: 'memory', instruction: 'Reference relevant memories. State explicitly if none exist.' },
  { id: 7, name: 'compounding', instruction: 'Prefer current strategy. Justify any direction change.' },
  { id: 8, name: 'cost_value', instruction: 'State action cost. Recommend lower-cost alternatives at 80%+ outcome.' },
  { id: 9, name: 'simplicity', instruction: 'Choose fewest dependencies. Justify added complexity.' },
  { id: 10, name: 'uncertainty', instruction: 'State confidence levels. Flag data gaps. Never assume.' },
];
