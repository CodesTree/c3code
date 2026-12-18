export function isWorkshopHostAuthorized(subject: string): boolean {
  return (
    subject === "desktop-bootstrap" ||
    subject === "administrative-bootstrap" ||
    subject === "reusable-dev-token-child"
  );
}
