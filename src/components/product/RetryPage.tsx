import { AccountPage } from "./AccountPage";
import styles from "./AccountPage.module.css";

export function RetryPage({ retry }: { retry: () => void }) {
  return (
    <AccountPage eyebrow="Something went wrong" title="Let’s try that again">
      <p className={styles.description}>If this keeps happening, refresh the page.</p>
      <button type="button" className={styles.primaryButton} onClick={retry}>Try again</button>
    </AccountPage>
  );
}
