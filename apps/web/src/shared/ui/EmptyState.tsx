import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import "./empty-state.css";

export type EmptyAction = { label: string; onClick?: () => void; to?: string; primary?: boolean; testId?: string };

/**
 * An empty list that says what to do next (#207 §2): a sentence and one or two buttons ("İlk Dosyayı
 * Yükle", "Klasör Oluştur") instead of only "henüz yok".
 */
export function EmptyState({ text, actions = [], children }: { text: string; actions?: EmptyAction[]; children?: ReactNode }) {
  return (
    <div className="empty-state" data-testid="empty-state">
      <p>{text}</p>
      {children}
      {actions.length > 0 && (
        <div className="empty-state-actions">
          {actions.map((a) =>
            a.to ? (
              <Link key={a.label} to={a.to} className={`empty-state-link${a.primary ? " primary" : ""}`} data-testid={a.testId}>
                {a.label}
              </Link>
            ) : (
              <button key={a.label} type="button" className={a.primary ? "primary" : undefined} onClick={a.onClick} data-testid={a.testId}>
                {a.label}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}
