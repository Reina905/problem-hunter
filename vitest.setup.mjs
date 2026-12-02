// Keeps the default suite hermetic: no credentials from the developer's
// shell and no accidental network calls.
const credentialVariables = [
  "LLM_API_KEY",
  "SEARCH_API_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "SUPABASE_DB_URL",
];

for (const name of credentialVariables) {
  delete process.env[name];
}

globalThis.fetch = () => {
  throw new Error("Network access is disabled in tests. Inject a fake instead.");
};
