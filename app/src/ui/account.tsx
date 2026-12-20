import { createRoot } from "react-dom/client";
import AccountContent, { type AccountData } from "@/app/account/content";
import SupportForm from "@/app/account/support/support-form";

// This bundle is fetched only when someone opens the account tab.
export function mount(
  host: HTMLElement,
  identity: (name: string, email: string, iconRevision: string | null) => void,
) {
  const root = createRoot(host);
  const controller = new AbortController();
  async function refresh() {
    const { signal } = controller;
    if (signal.aborted) return;
    try {
      const response = await fetch("/api/account/settings", {
        cache: "no-store",
        signal,
      });
      if (signal.aborted) return;
      if (response.status === 401 || response.status === 403) {
        location.replace("/account");
        return;
      }
      if (!response.ok) throw new Error();
      const props: AccountData = await response.json();
      if (signal.aborted) return;
      identity(props.name, props.email, props.iconRevision);
      root.render(host.dataset.view === "support"
        ? <SupportForm />
        : <AccountContent {...props} refresh={refresh} onIconSaved={(revision) => identity(props.name, props.email, revision)} compact />);
    } catch {
      if (!signal.aborted)
        root.render(
          <p role="alert">
            設定を取得できませんでした。
            <button type="button" onClick={refresh}>
              再読み込み
            </button>
          </p>,
        );
    }
  }
  void refresh();
  return () => {
    controller.abort();
    root.unmount();
  };
}
