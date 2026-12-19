import { AccountPage } from "@/components/product/AccountPage";
import { redirect } from "next/navigation";
import { getSafeCallbackUrl } from "@/lib/authCallback";
import { isGoogleEnrollmentOpen } from "@/lib/googleAuthConfig";
import { readGoogleCompletion } from "@/lib/googleAuthCookies";
import { GoogleProfileForm } from "./GoogleProfileForm";

export default async function CompleteGoogleProfilePage() {
  if (!isGoogleEnrollmentOpen()) redirect("/signin?google=paused");
  const pending = await readGoogleCompletion();
  if (!pending) redirect("/signin?google=failed");

  return (
    <AccountPage eyebrow="Google sign-in" title={pending.link ? "Confirm your password" : "Finish creating your account"}>
      <GoogleProfileForm
        name={pending.name}
        email={pending.email}
        callbackUrl={getSafeCallbackUrl(pending.callbackUrl)}
        linking={!!pending.link}
      />
    </AccountPage>
  );
}
