/** `GET /projects/:pid/search/all?q=`: one box for file codes, issue and work numbers, titles and model elements (#207, Ctrl+K). */
export const PROJECT_SEARCH_MIN = 2;
export const PROJECT_SEARCH_GROUP_LIMIT = 8;

export interface ProjectSearchFileHit {
  id: string;
  name: string;
  documentCode: string | null;
  folderPath: string;
  /** Current version, for opening the file. */
  versionId: string;
}
export interface ProjectSearchIssueHit {
  id: string;
  number: number;
  title: string;
  status: string;
}
export interface ProjectSearchWorkHit {
  id: string;
  number: string;
  title: string;
  status: string;
  typeName: string;
}
export interface ProjectSearchElementHit {
  guid: string;
  name: string | null;
  cls: string;
  storey: string | null;
  fileName: string;
  versionId: string;
}
export interface ProjectSearchDto {
  query: string;
  files: ProjectSearchFileHit[];
  issues: ProjectSearchIssueHit[];
  works: ProjectSearchWorkHit[];
  elements: ProjectSearchElementHit[];
}
