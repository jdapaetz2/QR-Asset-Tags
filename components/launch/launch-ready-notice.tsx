import { PrimaryButton } from "@/components/ui/primary-button";

/**
 * Engineering Phase E5A: the dashboard's notice while a launch version waits for the customer's Administrator
 * (staff never see it: the launch versions are readable by Administrators only).
 */
export function LaunchReadyNotice({ count, label }: { count: number; label: string }) {
  return (
    <section
      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-iron-200 bg-card p-4"
      data-testid="launch-ready-notice"
    >
      <div className="min-w-0 text-sm">
        <h2 className="font-medium">Your equipment pages are ready to check</h2>
        <p className="text-muted-foreground">
          {count} {count === 1 ? "machine" : "machines"}, version <span className="font-mono text-xs">{label}</span>. Check one page for each
          model, then approve or ask for changes.
        </p>
      </div>
      <PrimaryButton href="/dashboard/launch" className="h-11 sm:h-[30px]">
        Check your pages
      </PrimaryButton>
    </section>
  );
}
