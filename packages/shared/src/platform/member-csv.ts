/**
 * CSV tables of people for the member list and the administration user list (#207): invitations
 * from a file for a project, users from a file for the installation. Pure and checked row by row;
 * nothing is sent or created from here: the screen shows the result and acts only on an explicit
 * button. Error codes are translated by the screen (`memberCsv.errors.<code>`).
 */
import { importKey, parseCsvTable } from "./people-import.js";

export type MemberCsvColumn = "email" | "name" | "company" | "role" | "password";
export type MemberCsvErrorCode = "emailMissing" | "emailInvalid" | "emailDuplicate" | "companyUnknown" | "roleUnknown" | "passwordMissing";

const HEADERS: Record<string, MemberCsvColumn> = {
  email: "email", emailaddress: "email", mail: "email", eposta: "email", epostaadresi: "email",
  name: "name", fullname: "name", ad: "name", adsoyad: "name", adisoyadi: "name", isim: "name",
  company: "company", firm: "company", firma: "company", sirket: "company", organisation: "company", organization: "company",
  role: "role", roles: "role", rol: "role", roller: "role", projectrole: "role", projerolu: "role",
  password: "password", sifre: "password", parola: "password",
};

export const MEMBER_CSV_MAX_ROWS = 500;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface MemberCsvRow {
  /** Line in the file (the header is line 1). */
  line: number;
  email: string;
  name: string;
  companyId: string | null;
  roleIds: string[];
  password: string;
  errors: { code: MemberCsvErrorCode; value?: string }[];
}

export interface MemberCsvResult {
  rows: MemberCsvRow[];
  /** "empty" | "noEmailColumn" | "tooManyRows": problems of the whole file. */
  fileError: "empty" | "noEmailColumn" | "tooManyRows" | null;
}

export interface MemberCsvOptions {
  companies: { id: string; name: string; code?: string | null }[];
  roles: { id: string; name: string }[];
  /** The administration user list needs a password per row (the person changes it at first sign-in). */
  requirePassword?: boolean;
}

/** Rows of a CSV text (or an already split table), the first row being the header. */
export function parseMemberCsv(input: string | string[][], options: MemberCsvOptions): MemberCsvResult {
  const table = (typeof input === "string" ? parseCsvTable(input) : input).filter((r) => r.some((c) => String(c ?? "").trim()));
  if (!table.length) return { rows: [], fileError: "empty" };
  const header = table[0]!.map((h) => HEADERS[importKey(String(h ?? ""))]);
  if (!header.includes("email")) return { rows: [], fileError: "noEmailColumn" };
  const body = table.slice(1);
  if (!body.length) return { rows: [], fileError: "empty" };
  const seen = new Set<string>();
  const rows = body.slice(0, MEMBER_CSV_MAX_ROWS).map((cells, i): MemberCsvRow => {
    const get = (c: MemberCsvColumn) => {
      const at = header.indexOf(c);
      return at >= 0 ? String(cells[at] ?? "").trim() : "";
    };
    const row: MemberCsvRow = { line: i + 2, email: get("email").toLowerCase(), name: get("name").slice(0, 200), companyId: null, roleIds: [], password: get("password"), errors: [] };
    if (!row.email) row.errors.push({ code: "emailMissing" });
    else if (!EMAIL.test(row.email) || row.email.length > 320) row.errors.push({ code: "emailInvalid", value: row.email });
    else if (seen.has(row.email)) row.errors.push({ code: "emailDuplicate", value: row.email });
    if (row.email) seen.add(row.email);
    const company = get("company");
    if (company) {
      const k = importKey(company);
      const found = options.companies.find((c) => importKey(c.name) === k || (c.code && importKey(c.code) === k));
      if (found) row.companyId = found.id;
      else row.errors.push({ code: "companyUnknown", value: company });
    }
    for (const value of get("role").split(/[;,|\n]/).map((v) => v.trim()).filter(Boolean)) {
      const role = options.roles.find((r) => importKey(r.name) === importKey(value));
      if (!role) row.errors.push({ code: "roleUnknown", value });
      else if (!row.roleIds.includes(role.id)) row.roleIds.push(role.id);
    }
    if (options.requirePassword && !row.password) row.errors.push({ code: "passwordMissing" });
    return row;
  });
  return { rows, fileError: body.length > MEMBER_CSV_MAX_ROWS ? "tooManyRows" : null };
}

/** One CSV cell; a leading = + - @ is neutralised so a spreadsheet never runs it as a formula. */
export function csvCell(value: unknown, delimiter = ";"): string {
  let s = value == null ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /["\r\n]/.test(s) || s.includes(delimiter) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** A CSV text (semicolon-separated, UTF-8 with BOM, as Excel in Turkish locales expects). */
export function toCsv(rows: unknown[][], delimiter = ";"): string {
  return "﻿" + rows.map((r) => r.map((c) => csvCell(c, delimiter)).join(delimiter)).join("\r\n") + "\r\n";
}
