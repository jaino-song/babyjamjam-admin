export default function ServiceRecordAdminLayout({
    children,
}: Readonly<{ children: React.ReactNode }>) {
    return (
        <main data-component="desktop_service-record-admin_shell" data-slot="service-record-admin-shell" className="service-record-admin-shell">
            {children}
        </main>
    );
}
