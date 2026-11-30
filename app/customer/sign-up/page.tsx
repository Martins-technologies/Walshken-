import { ClientAccess } from "@/components/walshken/client-access";
import { clientEmailAvailable } from "@/lib/walshken/client-email";
import { clientPortalEnabled } from "@/lib/walshken/client-feature";
import { CustomerAccess } from "@/components/walshken/customer-pages";

export const metadata = { title: "Create your client account" };

export default async function CustomerSignUpPage() {
  if (clientPortalEnabled()) return <ClientAccess mode="register" emailAvailable={await clientEmailAvailable()}/>;
  return <CustomerAccess mode="sign-up"/>;
}
