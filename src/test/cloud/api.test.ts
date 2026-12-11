import * as assert from "node:assert"
import sinon from "sinon"
import * as vscode from "vscode"
import { ApiService } from "../../cloud/api"
import { DEFAULT_BASE_URL } from "../../env"
import { mockResponse } from "../testUtils"

suite("cloud/api", () => {
  teardown(() => sinon.restore())

  suite("getDashboardUrl", () => {
    test("returns correct URL", () => {
      const url = new ApiService().getDashboardUrl("my-team", "my-app")
      assert.strictEqual(
        url,
        "https://dashboard.fastapicloud.com/my-team/apps/my-app/general",
      )
    })
  })

  suite("requestDeviceCode", () => {
    test("returns device code response on success", async () => {
      const fetchStub = sinon.stub(globalThis, "fetch").resolves(
        mockResponse({
          device_code: "dc_123",
          user_code: "UC-456",
          verification_uri: "https://example.com/verify",
          verification_uri_complete: "https://example.com/verify?code=UC-456",
          expires_in: 900,
          interval: 5,
        }),
      )

      const result = await new ApiService().requestDeviceCode("test-client")

      assert.deepStrictEqual(result, {
        device_code: "dc_123",
        user_code: "UC-456",
        verification_uri: "https://example.com/verify",
        verification_uri_complete: "https://example.com/verify?code=UC-456",
        expires_in: 900,
        interval: 5,
      })

      const [url, options] = fetchStub.firstCall.args
      assert.strictEqual(url, `${DEFAULT_BASE_URL}/device/code`)
      assert.strictEqual(options?.method, "POST")
      assert.ok(
        (options?.headers as Record<string, string> | undefined)?.[
          "Content-Type"
        ]?.includes("x-www-form-urlencoded"),
      )
    })

    test("defaults optional fields", async () => {
      sinon.stub(globalThis, "fetch").resolves(
        mockResponse({
          device_code: "dc_123",
          user_code: "UC-456",
          verification_uri: "https://example.com/verify",
        }),
      )

      const result = await new ApiService().requestDeviceCode("test-client")

      assert.strictEqual(result.verification_uri_complete, "")
      assert.strictEqual(result.expires_in, undefined)
      assert.strictEqual(result.interval, undefined)
    })

    test("throws on non-ok response", async () => {
      sinon.stub(globalThis, "fetch").resolves(mockResponse({}, false, 500))

      await assert.rejects(
        () => new ApiService().requestDeviceCode("test-client"),
        /Device code request failed: 500/,
      )
    })

    test("throws on invalid response data", async () => {
      sinon.stub(globalThis, "fetch").resolves(mockResponse({}))

      await assert.rejects(
        () => new ApiService().requestDeviceCode("test-client"),
        /Invalid response from device code endpoint/,
      )
    })
  })

  suite("getUser", () => {
    test("returns user on success", async () => {
      sinon
        .stub(globalThis, "fetch")
        .resolves(
          mockResponse({ email: "test@example.com", full_name: "Test User" }),
        )

      const result = await new ApiService().getUser("test_token")

      assert.deepStrictEqual(result, {
        email: "test@example.com",
        full_name: "Test User",
      })
    })

    test("returns null on non-ok response", async () => {
      sinon.stub(globalThis, "fetch").resolves(mockResponse({}, false, 401))

      const result = await new ApiService().getUser("bad_token")

      assert.strictEqual(result, null)
    })

    test("returns null on network error", async () => {
      sinon.stub(globalThis, "fetch").rejects(new Error("fetch failed"))

      const result = await new ApiService().getUser("test_token")

      assert.strictEqual(result, null)
    })

    test("reports the token as rejected on 401", async () => {
      sinon.stub(globalThis, "fetch").resolves(mockResponse({}, false, 401))
      const api = new ApiService()
      const rejected = sinon.stub()
      api.onDidRejectToken(rejected)

      await api.getUser("bad_token")

      assert.ok(rejected.calledOnceWith("bad_token"))
    })

    test("does not report the token as rejected on other errors", async () => {
      sinon.stub(globalThis, "fetch").resolves(mockResponse({}, false, 500))
      const api = new ApiService()
      const rejected = sinon.stub()
      api.onDidRejectToken(rejected)

      await api.getUser("test_token")

      assert.ok(rejected.notCalled)
    })
  })

  suite("logout", () => {
    test("revokes the token", async () => {
      const fetchStub = sinon
        .stub(globalThis, "fetch")
        .resolves(mockResponse(null, true, 204))

      await new ApiService().logout("test_token")

      const [url, options] = fetchStub.firstCall.args
      assert.strictEqual(url, `${DEFAULT_BASE_URL}/logout`)
      assert.strictEqual(options?.method, "POST")
      const headers = options?.headers as Record<string, string>
      assert.strictEqual(headers.Authorization, "Bearer test_token")
      assert.ok(headers["User-Agent"]?.startsWith("fastapi-vscode/"))
      assert.ok(options?.signal instanceof AbortSignal)
    })

    test("throws when FastAPI Cloud doesn't revoke the token", async () => {
      sinon.stub(globalThis, "fetch").resolves(mockResponse({}, false, 500))

      await assert.rejects(
        () => new ApiService().logout("test_token"),
        /Logout failed: 500/,
      )
    })

    test("throws on network error", async () => {
      sinon.stub(globalThis, "fetch").rejects(new TypeError("fetch failed"))

      await assert.rejects(
        () => new ApiService().logout("test_token"),
        /fetch failed/,
      )
    })

    test("does not report the token as rejected", async () => {
      sinon.stub(globalThis, "fetch").resolves(mockResponse({}, false, 401))
      const api = new ApiService()
      const rejected = sinon.stub()
      api.onDidRejectToken(rejected)

      await assert.rejects(() => api.logout("test_token"))

      assert.ok(rejected.notCalled)
    })
  })

  suite("pollDeviceToken", () => {
    test("returns token on success", async () => {
      const fetchStub = sinon
        .stub(globalThis, "fetch")
        .resolves(mockResponse({ access_token: "test_token_123" }))

      const result = await new ApiService().pollDeviceToken(
        "test-client",
        "dc_123",
      )

      assert.strictEqual(result, "test_token_123")
      assert.strictEqual(
        fetchStub.firstCall.args[0],
        `${DEFAULT_BASE_URL}/token`,
      )
    })

    test("polls on authorization_pending then succeeds", async () => {
      const clock = sinon.useFakeTimers({ shouldAdvanceTime: true })
      const fetchStub = sinon.stub(globalThis, "fetch")

      fetchStub
        .onFirstCall()
        .resolves(mockResponse({ error: "authorization_pending" }, false, 400))
      fetchStub
        .onSecondCall()
        .resolves(mockResponse({ access_token: "token_after_poll" }))

      const resultPromise = new ApiService().pollDeviceToken(
        "test-client",
        "dc_123",
        100,
      )

      await clock.tickAsync(150)

      const result = await resultPromise

      assert.strictEqual(result, "token_after_poll")
      assert.strictEqual(fetchStub.callCount, 2)

      clock.restore()
    })

    test("waits five seconds longer after slow_down", async () => {
      const clock = sinon.useFakeTimers()
      const fetchStub = sinon.stub(globalThis, "fetch")

      fetchStub
        .onFirstCall()
        .resolves(mockResponse({ error: "slow_down" }, false, 400))
      fetchStub
        .onSecondCall()
        .resolves(mockResponse({ access_token: "token_after_slow_down" }))

      const resultPromise = new ApiService().pollDeviceToken(
        "test-client",
        "dc_123",
        100,
      )

      await clock.tickAsync(5000)
      assert.strictEqual(fetchStub.callCount, 1)

      await clock.tickAsync(100)

      assert.strictEqual(await resultPromise, "token_after_slow_down")
      assert.strictEqual(fetchStub.callCount, 2)

      clock.restore()
    })

    test("throws on expired_token", async () => {
      sinon
        .stub(globalThis, "fetch")
        .resolves(mockResponse({ error: "expired_token" }, false, 400))

      await assert.rejects(
        () => new ApiService().pollDeviceToken("test-client", "dc_123"),
        /Device code has expired/,
      )
    })

    test("throws on unknown error", async () => {
      sinon
        .stub(globalThis, "fetch")
        .resolves(mockResponse({ error: "server_error" }, false, 500))

      await assert.rejects(
        () => new ApiService().pollDeviceToken("test-client", "dc_123"),
        /Device token request failed: server_error/,
      )
    })

    test("throws on abort signal", async () => {
      sinon
        .stub(globalThis, "fetch")
        .resolves(mockResponse({ error: "authorization_pending" }, false, 400))

      const controller = new AbortController()
      controller.abort()

      await assert.rejects(
        () =>
          new ApiService().pollDeviceToken(
            "test-client",
            "dc_123",
            100,
            controller.signal,
          ),
        /Sign-in cancelled/,
      )
    })
  })

  suite("instance methods", () => {
    let api: ApiService
    let getSessionStub: sinon.SinonStub

    function mockSession(token: string | null) {
      getSessionStub.resolves(
        token
          ? {
              accessToken: token,
              id: "s1",
              account: { id: "a", label: "l" },
              scopes: [],
            }
          : null,
      )
    }

    setup(() => {
      getSessionStub = sinon.stub(vscode.authentication, "getSession")
      mockSession("test_token")
      api = new ApiService()
    })

    test("getTeams returns team data", async () => {
      sinon.stub(globalThis, "fetch").resolves(
        mockResponse({
          data: [{ id: "t1", name: "Team 1", slug: "team-1" }],
        }),
      )

      const teams = await api.getTeams()

      assert.strictEqual(teams.length, 1)
      assert.strictEqual(teams[0].slug, "team-1")
    })

    test("getTeamAccess returns entitlements", async () => {
      const fetchStub = sinon.stub(globalThis, "fetch").resolves(
        mockResponse({
          role: "owner",
          is_owner: true,
          permissions: ["app:write"],
          entitlements: {
            max_apps: 25,
            max_replicas: 100,
            max_custom_domains: 20,
            max_seats: 10,
            log_retention_days: 14,
            metrics_retention_days: 14,
            advanced_metrics_enabled: true,
          },
        }),
      )

      const access = await api.getTeamAccess("team-id")

      assert.strictEqual(
        fetchStub.firstCall.args[0],
        `${DEFAULT_BASE_URL}/teams/team-id/access`,
      )
      assert.strictEqual(access.entitlements.log_retention_days, 14)
      assert.strictEqual(access.entitlements.advanced_metrics_enabled, true)
    })

    test("throws when not authenticated", async () => {
      mockSession(null)

      await assert.rejects(() => api.getTeams(), /Not authenticated/)
    })

    test("throws with detail message from API error response", async () => {
      sinon.stub(globalThis, "fetch").resolves(
        mockResponse(
          {
            detail:
              "App limit reached (3). Upgrade your plan to create more apps.",
          },
          false,
          403,
        ),
      )

      await assert.rejects(
        () => api.createApp("team-id", "New App"),
        /App limit reached \(3\). Upgrade your plan to create more apps\./,
      )
    })

    test("falls back to generic message when no detail in error response", async () => {
      sinon.stub(globalThis, "fetch").resolves(mockResponse({}, false, 500))

      await assert.rejects(
        () => api.createApp("team-id", "New App"),
        /API request failed: POST \/apps\/ returned 500/,
      )
    })

    test("falls back to generic message when response body is not JSON", async () => {
      sinon.stub(globalThis, "fetch").resolves({
        ok: false,
        status: 502,
        statusText: "Bad Gateway",
        json: async () => {
          throw new SyntaxError("Unexpected token")
        },
      } as unknown as Response)

      await assert.rejects(
        () => api.createApp("team-id", "New App"),
        /API request failed: POST \/apps\/ returned 502/,
      )
    })

    test("getApps returns app data", async () => {
      sinon.stub(globalThis, "fetch").resolves(
        mockResponse({
          data: [{ id: "a1", name: "App 1", slug: "app-1" }],
        }),
      )

      const apps = await api.getApps("team-id")

      assert.strictEqual(apps.length, 1)
      assert.strictEqual(apps[0].slug, "app-1")
    })

    test("getAppLogs requests paginated logs", async () => {
      const fetchStub = sinon.stub(globalThis, "fetch").resolves(
        mockResponse({
          logs: [
            {
              timestamp: "2025-01-15T10:30:00Z",
              timestamp_ns: "1736937000000000000",
              message: "line 1",
              level: "info",
            },
          ],
          has_more: true,
        }),
      )

      const response = await api.getAppLogs({
        appId: "app-id",
        beforeNs: "1736937001000000000",
        limit: 500,
      })

      assert.strictEqual(
        fetchStub.firstCall.args[0],
        `${DEFAULT_BASE_URL}/apps/app-id/logs?before_ns=1736937001000000000&limit=500`,
      )
      assert.strictEqual(response.logs.length, 1)
      assert.strictEqual(response.has_more, true)
    })

    test("createApp sends POST", async () => {
      const fetchStub = sinon
        .stub(globalThis, "fetch")
        .resolves(mockResponse({ id: "a1", name: "New App", slug: "new-app" }))

      await api.createApp("team-id", "New App")

      const [, options] = fetchStub.firstCall.args
      assert.strictEqual(options?.method, "POST")
    })

    test("streamAppLogs throws with detail message from API error response", async () => {
      sinon
        .stub(globalThis, "fetch")
        .resolves(mockResponse({ detail: "App not found" }, false, 404))

      const stream = api.streamAppLogs({
        appId: "app-id",
        tail: 100,
        since: "2024-01-01T00:00:00Z",
        follow: false,
      })

      await assert.rejects(() => stream.next(), /App not found/)
    })

    test("streamAppLogs falls back to generic message when no detail", async () => {
      sinon.stub(globalThis, "fetch").resolves(mockResponse({}, false, 502))

      const stream = api.streamAppLogs({
        appId: "app-id",
        tail: 100,
        since: "2024-01-01T00:00:00Z",
        follow: false,
      })

      await assert.rejects(() => stream.next(), /Failed to stream logs: 502/)
    })

    test("reports the token as rejected on 401", async () => {
      mockSession("revoked_token")
      sinon
        .stub(globalThis, "fetch")
        .resolves(mockResponse({ detail: "Invalid credentials" }, false, 401))
      const rejected = sinon.stub()
      api.onDidRejectToken(rejected)

      await assert.rejects(() => api.getTeams(), /Invalid credentials/)

      assert.ok(rejected.calledOnceWith("revoked_token"))
    })

    test("streamAppLogs reports the token as rejected on 401", async () => {
      mockSession("revoked_token")
      sinon.stub(globalThis, "fetch").resolves(mockResponse({}, false, 401))
      const rejected = sinon.stub()
      api.onDidRejectToken(rejected)

      const stream = api.streamAppLogs({
        appId: "app-id",
        tail: 100,
        since: "2024-01-01T00:00:00Z",
        follow: false,
      })

      await assert.rejects(() => stream.next())
      assert.ok(rejected.calledOnceWith("revoked_token"))
    })

    test("request includes auth header and user-agent", async () => {
      mockSession("my_token")

      const fetchStub = sinon
        .stub(globalThis, "fetch")
        .resolves(mockResponse({ data: [] }))

      await api.getTeams()

      const [, options] = fetchStub.firstCall.args
      const headers = options?.headers as Record<string, string>
      assert.strictEqual(headers.Authorization, "Bearer my_token")
      assert.ok(headers["User-Agent"]?.startsWith("fastapi-vscode/"))
    })
  })
})
