import { HeartHandshake } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/usip/Shell";

/**
 * Customers, Renewals and QBRs are empty until a deal is won, which is what
 * makes a customer (server/services/wonToCustomer). They said "No customers",
 * seven empty columns and "No QBRs scheduled", and nobody could tell how one
 * comes to be (2027-01-01).
 */
export function NoCustomersYet() {
  return (
    <EmptyState icon={HeartHandshake} title="No customers yet"
      description="A company becomes a customer when you win a deal with it. Its health, renewal and reviews are kept here from then on."
      action={<Button asChild variant="outline" size="sm"><Link href="/pipeline">Open Pipeline</Link></Button>} />
  );
}
