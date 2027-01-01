import { HeartHandshake } from "lucide-react";
import { Link, useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/usip/Shell";
import { AddCustomer } from "@/components/usip/CustomerContract";

/**
 * Customers, Renewals and QBRs are empty until a deal is won, which is what
 * makes a customer (server/services/wonToCustomer). They said "No customers",
 * seven empty columns and "No QBRs scheduled", and nobody could tell how one
 * comes to be (2027-01-01).
 */
export function NoCustomersYet() {
  const [, setLocation] = useLocation();
  return (
    <EmptyState icon={HeartHandshake} title="No customers yet"
      description="A company becomes a customer when you win a deal with it, or when you add it yourself. Its health, renewal and reviews are kept here from then on."
      action={<div className="flex flex-wrap justify-center gap-2"><AddCustomer onAdded={(id) => setLocation(`/customers?customer=${id}`)} /><Button asChild variant="outline" size="sm"><Link href="/pipeline">Open Pipeline</Link></Button></div>} />
  );
}
