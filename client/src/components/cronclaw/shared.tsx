import { useMemo, type ReactNode } from "react";
import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, CalendarClock, WifiOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CronclawError, sanitize, type Lamp } from "@/lib/cronclaw";

const TONE: Record<Lamp["tone"], string> = {
  yellow: "bg-amber-400",
  green: "bg-emerald-500",
  red: "bg-red-500",
  cancelled: "bg-muted-foreground/50",
};

export function LampDot({ lamp, className }: { lamp: Lamp; className?: string }) {
  return (
    <span
      title={lamp.title}
      className={cn("inline-block h-2 w-2 rounded-full shrink-0", TONE[lamp.tone], lamp.tone === "yellow" && "animate-pulse", className)}
    />
  );
}

export function LampLabel({ lamp }: { lamp: Lamp }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-sm" title={lamp.title}>
      <LampDot lamp={lamp} />
      {lamp.word}
    </span>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="text-sm text-muted-foreground py-6 text-center">{children}</p>;
}

export function Offline() {
  return (
    <div className="flex flex-col items-center gap-2 py-16 text-muted-foreground">
      <WifiOff className="h-6 w-6" />
      <p className="text-sm font-medium">Offline</p>
    </div>
  );
}

export function ErrorState({ error }: { error: unknown }) {
  if (error instanceof CronclawError && error.offline) return <Offline />;
  if (error instanceof CronclawError && error.status === 403) return <Empty>Not allowed</Empty>;
  if (error instanceof CronclawError && error.status === 404) return <Empty>Not found</Empty>;
  return <Empty>{error instanceof Error ? error.message : "Failed"}</Empty>;
}

export function PageShell({ title, back, actions, children }: { title: ReactNode; back?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="min-h-screen bg-background">
      <div className="max-w-4xl mx-auto p-4 sm:p-6 space-y-6">
        <div className="flex items-center gap-3">
          <Link href={back ?? "/"}>
            <Button variant="ghost" size="icon" aria-label="Back">
              <ArrowLeft className="h-4 w-4" />
            </Button>
          </Link>
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <CalendarClock className="h-5 w-5 text-primary shrink-0" />
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight truncate">{title}</h1>
          </div>
          {actions}
        </div>
        {children}
      </div>
    </div>
  );
}

/** Whether this browser session may use the panel (admin via Cloudflare, or LAN). */
export function useCronclawAccess() {
  return useQuery<{ allowed: boolean; via?: string }>({
    queryKey: ["/api/cronclaw/_access"],
    staleTime: 5 * 60 * 1000,
  });
}

/** Renders Cronclaw's server-side HTML. Always sanitized here, never trusted. */
export function Html({ html, className }: { html: string | null | undefined; className?: string }) {
  const clean = useMemo(() => sanitize(html), [html]);
  return <div className={cn("cronclaw-html", className)} dangerouslySetInnerHTML={{ __html: clean }} />;
}
