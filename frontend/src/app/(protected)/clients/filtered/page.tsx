"use client";

import { useRouter, useSearchParams } from "next/navigation";

import { FilteredClientsView } from "@/components/app/clients/FilteredClientsView";

export default function FilteredClientsPage() {
    const router = useRouter();
    const searchParams = useSearchParams();

    return (
        <FilteredClientsView
            requestedFilter={searchParams.get("filter")}
            onClose={() => router.push("/")}
            onReturnToClients={() => router.push("/clients")}
        />
    );
}
