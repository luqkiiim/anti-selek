import type { ReactNode } from "react";
import Link from "next/link";
import "@fontsource/nunito-sans/900.css";
import styles from "./AccountPage.module.css";

export function AccountPage({ title, eyebrow, children, homeLink = false }: {
  title: string;
  eyebrow: string;
  children: ReactNode;
  homeLink?: boolean;
}) {
  const brand = <>Anti-Selek<span aria-hidden="true">.</span></>;
  return (
    <main className={`product-root ${styles.page}`}>
      <div className={styles.shell}>
        <div className={styles.brand}>
          {homeLink ? <Link href="/">{brand}</Link> : brand}
        </div>
        <section className={styles.panel} aria-labelledby="account-title">
          <header className={styles.intro}>
            <p className={styles.eyebrow}>{eyebrow}</p>
            <h1 className={styles.title} id="account-title">{title}</h1>
          </header>
          {children}
        </section>
      </div>
    </main>
  );
}

export function AccountLoading({ children }: { children: ReactNode }) {
  return (
    <main className={`product-root ${styles.page}`}>
      <div className={styles.shell}>
        <div className={styles.brand}>Anti-Selek<span aria-hidden="true">.</span></div>
        <div className={styles.loadingPanel} role="status">{children}</div>
      </div>
    </main>
  );
}
