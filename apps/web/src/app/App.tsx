import { AppSkeleton } from "../shared/ui/Skeleton";
import { ForcePasswordChange } from "../features/auth/components/ForcePasswordChange";
import { useAuth } from "./context/auth";
import { AppRoutes } from "./routes/AppRoutes";

export function App() {
  const { user, loading } = useAuth();

  // The shell's shape at once (the same as index.html before the scripts), not a full-page spinner.
  if (loading) return <AppSkeleton />;

  // While the temporary password stands, the server answers only the change and sign-out routes
  // (403 password_change_required), so the app behind the dialog is not mounted at all.
  if (user?.mustChangePassword) return <ForcePasswordChange />;
  return <AppRoutes user={user} />;
}
