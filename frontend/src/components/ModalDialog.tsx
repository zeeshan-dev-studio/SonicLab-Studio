import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Pencil } from "lucide-react";

export interface ModalRequest {
  title: string;
  message: string;
  confirmText?: string;
  danger?: boolean;
  inputValue?: string | null;
}

interface ModalDialogProps {
  request: ModalRequest | null;
  onResolve: (result: string | boolean | null) => void;
}

export function ModalDialog({ request, onResolve }: ModalDialogProps) {
  const [val, setVal] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const confirmRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!request) return;
    setVal(request.inputValue ?? "");
    const timer = setTimeout(() => {
      if (request.inputValue != null) {
        inputRef.current?.focus();
        inputRef.current?.select();
      } else {
        confirmRef.current?.focus();
      }
    }, 10);
    return () => clearTimeout(timer);
  }, [request]);

  useEffect(() => {
    if (!request) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onResolve(request.inputValue != null ? null : false);
      else if (e.key === "Enter") {
        e.preventDefault();
        onResolve(request.inputValue != null ? val : true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [request, val, onResolve]);

  if (!request) return null;
  const isPrompt = request.inputValue != null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="studio-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onResolve(isPrompt ? null : false);
      }}
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div className="w-full max-w-md rounded-xl bg-[var(--studio-panel)] border border-[var(--studio-border-strong)] p-5 shadow-2xl flex flex-col gap-3.5">
        <h3 id="studio-modal-title" className="text-base font-bold tracking-tight flex items-center gap-2">
          {request.danger && <AlertTriangle className="w-4 h-4 text-red-400" />}
          {isPrompt && <Pencil className="w-4 h-4 text-blue-400" />}
          {request.title}
        </h3>
        <p className="text-sm text-[var(--studio-muted)]">{request.message}</p>
        {isPrompt && (
          <input
            ref={inputRef}
            type="text"
            value={val}
            onChange={(e) => setVal(e.target.value)}
            className="w-full px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm focus:outline-none focus:border-blue-500"
          />
        )}
        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={() => onResolve(isPrompt ? null : false)}
            className="px-3.5 py-2 rounded-lg text-sm font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] hover:border-[var(--studio-border-strong)] transition cursor-pointer"
          >
            Cancel
          </button>
          <button
            ref={confirmRef}
            type="button"
            onClick={() => onResolve(isPrompt ? val : true)}
            className={`px-3.5 py-2 rounded-lg text-sm font-semibold text-white transition cursor-pointer ${
              request.danger ? "bg-red-600 hover:bg-red-700" : "bg-blue-600 hover:bg-blue-700"
            }`}
          >
            {request.confirmText || "Confirm"}
          </button>
        </div>
      </div>
    </div>
  );
}
