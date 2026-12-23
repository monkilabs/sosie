/** The docs, in reading order, grouped as the sidebar shows them. */
export const DOCS = [
  { group: 'Start', pages: [
    { path: 'docs/', file: 'index', title: 'Getting started' },
    { path: 'docs/how-it-works/', file: 'how-it-works', title: 'How it works' },
    { path: 'docs/comparison/', file: 'comparison', title: 'Compared with other tools' },
  ] },
  { group: 'Sources', pages: [
    { path: 'docs/postgres/', file: 'postgres', title: 'Postgres' },
    { path: 'docs/mysql/', file: 'mysql', title: 'MySQL' },
    { path: 'docs/mongodb/', file: 'mongodb', title: 'MongoDB' },
    { path: 'docs/sqlserver/', file: 'sqlserver', title: 'SQL Server' },
    { path: 'docs/rest/', file: 'rest', title: 'REST APIs' },
    { path: 'docs/graphql/', file: 'graphql', title: 'GraphQL APIs' },
  ] },
  { group: 'Reference', pages: [
    { path: 'docs/configuration/', file: 'configuration', title: 'Configuration' },
    { path: 'docs/mcp-and-scan/', file: 'mcp-and-scan', title: 'MCP and scan' },
    { path: 'docs/security/', file: 'security', title: 'Security' },
    { path: 'docs/tailscale/', file: 'tailscale', title: 'Over Tailscale' },
  ] },
];
