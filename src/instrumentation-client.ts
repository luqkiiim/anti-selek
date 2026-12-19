import { prepareHomeScreenInstall } from "./components/product/installPrompt";

// Android can offer installation before the club page has hydrated.
prepareHomeScreenInstall();
