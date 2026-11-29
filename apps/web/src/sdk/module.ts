/**
 * Web module contract (docs/modules/README.md). A module (ee/<id>, later its own package) adds
 * project pages, menu entries and capabilities through one object; the core never imports a
 * module directly except in app/modules.ts.
 */
import type { ComponentType, ReactNode } from "react";
import type { IconName } from "../shared/ui/Icon";
import type { ShellKey } from "../app/navigation/nav";
import { registerModelExtension } from "@sitekeep/shared";
import { provideWebCapability, type WebCapabilities } from "./capabilities";

export interface WebModule {
  id: string;
  /** Pages under /projects/:pid/ (React Router paths relative to the project). */
  projectRoutes?: { path: string; element: ReactNode }[];
  /** Project menu entries, appended to the named group. */
  projectNav?: { group: "work" | "model" | "planning" | "admin"; to: string; labelKey: ShellKey; icon: IconName; adminOnly?: boolean }[];
  capabilities?: Partial<WebCapabilities>;
  /**
   * Extensions the module's server side converts to IFC (Connect: ["rvt"]); the app opens them with the
   * model viewer like IFC (ServerModule.modelFormats, docs/features/MODEL_FORMATS.md).
   */
  modelExtensions?: string[];
  /**
   * Steps the module adds to the project set-up wizard (SDK 0.23.0), before the summary. The value a step
   * keeps goes to the server in the request's `extensions[id]` (ServerModule.projectSetup, same id).
   */
  projectSetupSteps?: ProjectSetupStep[];
}

/** What the wizard tells a module's step about the project being set up. */
export interface ProjectSetupStepContext {
  /** Project language. */
  language: string;
  projectCode: string;
  projectName: string;
  /** The real folders the project will get, with their ISO 19650 state (own or inherited). */
  folders: { path: string; state: "wip" | "shared" | "published" | "archived" | null }[];
  /**
   * Where to come back to after leaving the page (an external sign-in): opens the wizard again on this
   * step with its draft (kept in the browser).
   */
  returnPath: string;
}

export interface ProjectSetupStepProps {
  /** The step's value (undefined until the step sets one; kept in the wizard's draft, so JSON only). */
  value: unknown;
  onChange(value: unknown): void;
  context: ProjectSetupStepContext;
}

/** A module's step of the project set-up wizard. */
export interface ProjectSetupStep {
  /** Same id as the server's ProjectSetupExtension ("connect.autodesk"). */
  id: string;
  /** Step name and lead: text keys of the module ("integrations:setupStep.title"). */
  titleKey: string;
  leadKey?: string;
  /** Whether the step is offered (e.g. the connection is configured); asked when the wizard opens. A throw = not offered. */
  available?(): Promise<boolean>;
  Component: ComponentType<ProjectSetupStepProps>;
  /** What blocks "Next", in the interface language (`t` is the wizard's). */
  problems?(value: unknown, t: (key: string, options?: Record<string, unknown>) => string): string[];
  /** Lines shown in the summary step: label and value, in the interface language. */
  summary?(value: unknown, t: (key: string, options?: Record<string, unknown>) => string): [string, string][];
}

/** A module describes itself; nothing is registered until the app turns it on (activateWebModule). */
export function defineWebModule(m: WebModule): WebModule {
  return m;
}

/** Turns a module on: its capabilities become available (app/modules.ts, for the modules the server runs). */
export function activateWebModule(m: WebModule): void {
  for (const [key, impl] of Object.entries(m.capabilities ?? {}) as [keyof WebCapabilities, never][]) provideWebCapability(key, impl);
  for (const ext of m.modelExtensions ?? []) registerModelExtension(ext);
}
