export interface Team {
  id: string
  name: string
  slug: string
}

export interface Entitlements {
  max_apps: number
  max_replicas: number
  max_custom_domains: number
  max_seats: number
  log_retention_days: number
  metrics_retention_days: number
  advanced_metrics_enabled: boolean
}

export interface TeamAccess {
  role: string
  is_owner: boolean
  permissions: string[]
  assignable_roles?: string[]
  entitlements: Entitlements
}

export interface App {
  id: string
  slug: string
  url: string
  team_id: string
}
export interface Config {
  app_id: string
  team_id: string
  app_slug?: string
}

export interface User {
  email: string
  full_name: string
}

export interface ListResponse<T> {
  data: T[]
  count: number
}

export interface AuthProvider {
  signOut(): Promise<void>
}

export type WorkspaceState =
  | { status: "not_configured" } // No config file exists
  | { status: "linked"; app: App; team: Team } // Successfully linked to an app
  | {
      status: "not_found" // Config exists but app/team not found (404)
      warningShown: boolean
    }
  | { status: "error" } // Config exists but transient error (network, 500, etc.)
  | { status: "refreshing" } // Currently fetching data
