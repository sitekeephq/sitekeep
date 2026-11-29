import type { CompanyDto, IssueDto, MemberDto } from "@sitekeep/shared";

export interface IssueNames {
  members: readonly MemberDto[] | null | undefined;
  companies: readonly CompanyDto[] | null | undefined;
}

/** Company id whose turn it is: the assigned firm, else the assignee's firm; nobody once closed. */
export function issueNextPartyId(i: IssueDto, n: IssueNames): string | null {
  if (i.status === "closed") return null;
  return i.assigneeCompanyId ?? n.members?.find((m) => m.userId === i.assigneeUserId)?.companyId ?? null;
}

/** "Sıradaki taraf": name of the firm whose turn it is. */
export function issueNextParty(i: IssueDto, n: IssueNames): string {
  const id = issueNextPartyId(i, n);
  if (!id) return "";
  return n.companies?.find((c) => c.id === id)?.name ?? n.members?.find((m) => m.companyId === id)?.companyName ?? "";
}

/** "Sorumlu": the person, else the firm, else the assignee of an imported BCF file (e-mail). */
export function issueResponsible(i: IssueDto, n: IssueNames): string {
  // Also when the person is no longer a project member: the server sends their name (#206).
  if (i.assigneeUserId) return n.members?.find((m) => m.userId === i.assigneeUserId)?.name ?? i.assigneeName ?? "";
  if (i.assigneeCompanyId) return n.companies?.find((c) => c.id === i.assigneeCompanyId)?.name ?? "";
  return i.importedFrom?.assignedTo ?? "";
}
