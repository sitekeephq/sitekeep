/**
 * What people read for a stored job / conversion error. New failures are stored readable
 * (errors.ts formatJobError); rows written before that may still hold "[object WebAssembly.Exception]"
 * and similar (#206), so they are replaced when shown, in the request's language.
 */
import { isIfcReaderError } from "./errors.js";
import { currentLanguage, msg, render } from "../i18n/index.js";

export function readableJobError(stored: string): string;
export function readableJobError(stored: string | null): string | null;
export function readableJobError(stored: string | null): string | null {
  if (stored && isIfcReaderError(stored)) return render(currentLanguage(), msg("jobs:queue.ifcReaderError"));
  return stored;
}
