import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import type { UserDto } from "@sitekeep/shared";
import { api } from "../../shared/api/api";
import { queryClient } from "../providers/QueryProvider";
import { TOUR_STORAGE_KEY } from "../../features/onboarding/tour";
import { currentLanguage, markLanguagePending, pendingLanguage, setLanguage, supportedLanguage } from "../../i18n";
import { hubApi } from "../../shared/api/api-hub";
import { isChallenge } from "../../shared/api/api-security";
import { startOffline, stopOffline } from "../../offline/register";

/**
 * The profile's language wins once the user is known (another device chose it); a profile without
 * one takes the language picked on this browser, e.g. on the sign-in page.
 */
function syncLanguage(user: UserDto | null) {
  // While the temporary password stands the server answers only the change and sign-out routes;
  // the language is saved once the password is changed (reloadUser).
  if (!user || user.mustChangePassword) return;
  // A choice of this browser whose save did not finish (page left at once): it wins and is saved now.
  const pending = pendingLanguage();
  if (pending) {
    if (pending !== currentLanguage()) void setLanguage(pending);
    if (pending === user.language) markLanguagePending(null);
    else void hubApi.setPrefs({ language: pending }).then(() => markLanguagePending(null), () => undefined);
    return;
  }
  const chosen = supportedLanguage(user.language);
  if (chosen && chosen !== currentLanguage()) void setLanguage(chosen);
  else if (!user.language) void hubApi.setPrefs({ language: currentLanguage() }).catch(() => undefined);
}

interface AuthState {
  user: UserDto | null;
  loading: boolean;
  /** Password just used at login, for the forced-change form. */
  pendingCurrentPassword: string;
  /** "verify" / "enrol": a two-factor step follows (Login page), then completeSignIn. */
  login(email: string, password: string, privacyNoticeVersion?: number): Promise<"done" | "verify" | "enrol">;
  /** The user after the second step; the password is the one typed at the first (forced-change form). */
  completeSignIn(user: UserDto, password?: string): void;
  logout(): Promise<void>;
  reloadUser(): Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

let sessionCheck: Promise<UserDto | null> | null = null;

/**
 * Asks who is signed in before the first render (main.tsx), in parallel with the module list and the
 * texts; the AuthProvider takes this answer instead of asking again.
 */
export function startSessionCheck(): void {
  if (sessionCheck) return;
  sessionCheck = api.me();
  sessionCheck.catch(() => undefined); // read by the provider; never an unhandled rejection
}

function takeSessionCheck(): Promise<UserDto | null> {
  const pending = sessionCheck ?? api.me();
  sessionCheck = null;
  return pending;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [pendingCurrentPassword, setPendingCurrentPassword] = useState("");

  useEffect(() => {
    takeSessionCheck()
      .then((u) => {
        setUser(u);
        syncLanguage(u);
      })
      .catch(() => setUser(null))
      .finally(() => setLoading(false));
    const onUnauthorized = () => {
      queryClient.clear();
      // The session ended: the app's caches go; writes waiting offline stay for this user's next sign-in.
      void stopOffline({ clear: false });
      setUser(null);
    };
    window.addEventListener("cde:unauthorized", onUnauthorized);
    return () => window.removeEventListener("cde:unauthorized", onUnauthorized);
  }, []);

  const completeSignIn = useCallback((next: UserDto, password = "") => {
    setUser(next);
    syncLanguage(next);
    setPendingCurrentPassword(next.mustChangePassword ? password : "");
    if (next.mustChangePassword) {
      try {
        localStorage.removeItem(TOUR_STORAGE_KEY);
      } catch {
        /* private mode */
      }
    }
  }, []);

  const login = useCallback(
    async (email: string, password: string, privacyNoticeVersion?: number) => {
      const next = await api.login(email, password, privacyNoticeVersion);
      if (isChallenge(next)) return next.twoFactor;
      completeSignIn(next, password);
      return "done" as const;
    },
    [completeSignIn],
  );

  const logout = useCallback(async () => {
    await api.logout().catch(() => undefined);
    // Nothing of this user stays on the device: the app's caches and the offline queue go.
    await stopOffline({ clear: true }).catch(() => undefined);
    markLanguagePending(null); // another user may sign in next on this browser
    queryClient.clear();
    setUser(null);
    setPendingCurrentPassword("");
  }, []);

  const reloadUser = useCallback(async () => {
    const next = await api.me();
    setUser(next);
    if (!next?.mustChangePassword) {
      setPendingCurrentPassword("");
      syncLanguage(next);
    }
  }, []);

  // Offline mode (installable app, offline queue) for the signed-in user (offline/register.ts).
  const offlineUser = user && !user.mustChangePassword ? user.id : null;
  useEffect(() => {
    if (offlineUser) void startOffline(offlineUser).catch(() => undefined);
  }, [offlineUser]);

  return (
    <AuthContext.Provider value={{ user, loading, pendingCurrentPassword, login, completeSignIn, logout, reloadUser }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth outside AuthProvider");
  return ctx;
}
