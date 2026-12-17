import * as assert from "node:assert"
import sinon from "sinon"
import * as vscode from "vscode"
import { CloudCliError } from "../../../cloud/cli"
import type { Config } from "../../../cloud/types"
import { ui } from "../../../cloud/ui/dialogs"
import { type MenuActions, MenuHandler } from "../../../cloud/ui/menus"
import { stubCloudCli } from "../../testUtils"

const mockSession = {
  accessToken: "test_token",
  id: "session_id",
  account: { id: "account_id", label: "Test User" },
  scopes: [],
} as vscode.AuthenticationSession

const testWorkspaceUri = vscode.Uri.file("/tmp/test")

const config = { app_id: "a1", team_id: "t1" }
const app = {
  id: "a1",
  slug: "test-app",
  url: "https://test-app.example.com",
  team_id: "t1",
}
const team = { id: "t1", name: "Test Team", slug: "test-team" }

function stubAppDetails() {
  const cli = stubCloudCli()
  cli.run
    .withArgs(sinon.match.any, ["apps", "get", config.app_id])
    .resolves({ data: { app } })
  cli.run
    .withArgs(sinon.match.any, ["teams", "get", config.team_id])
    .resolves({ data: { team } })
  return cli
}

function createMenuHandler(
  config: Config | null = null,
  getActiveWorkspaceFolder: () => vscode.Uri | null = () => testWorkspaceUri,
) {
  const actions: MenuActions = {
    signOut: sinon.stub().resolves(),
    unlinkProject: sinon.stub().resolves(),
    deploy: sinon.stub().resolves(),
    viewLogs: sinon.stub().resolves(),
    setAppSlug: sinon.stub().resolves(),
  }

  const handler = new MenuHandler(
    async () => config,
    getActiveWorkspaceFolder,
    actions,
    "https://dashboard.staging.example.com",
  )

  return { handler, actions }
}

suite("cloud/ui/menus", () => {
  teardown(() => sinon.restore())

  suite("showMenu", () => {
    test("triggers sign in when not logged in", async () => {
      const { handler } = createMenuHandler()

      const getSessionStub = sinon
        .stub(vscode.authentication, "getSession")
        .resolves(null as any)

      await handler.showMenu()

      // Should call getSession with silent: true, then with createIfNone: true
      assert.strictEqual(getSessionStub.callCount, 2)
      assert.deepStrictEqual(getSessionStub.firstCall.args[2], { silent: true })
      assert.deepStrictEqual(getSessionStub.secondCall.args[2], {
        createIfNone: true,
      })
    })

    test("shows error when no workspace folder", async () => {
      const { handler } = createMenuHandler(
        null,
        () => null, // No workspace folder
      )

      sinon
        .stub(vscode.authentication, "getSession")
        .resolves(mockSession as any)
      const errorStub = sinon.stub(ui, "showErrorMessage")

      await handler.showMenu()

      assert.ok(errorStub.calledOnceWith("No workspace folder open"))
    })

    test("calls deploy when not configured", async () => {
      const { handler, actions } = createMenuHandler()

      sinon
        .stub(vscode.authentication, "getSession")
        .resolves(mockSession as any)

      await handler.showMenu()

      assert.ok((actions.deploy as sinon.SinonStub).calledOnce)
    })

    test("shows app menu when linked", async () => {
      const { handler } = createMenuHandler(config)
      stubAppDetails()

      sinon
        .stub(vscode.authentication, "getSession")
        .resolves(mockSession as any)
      const quickPickStub = sinon
        .stub(vscode.window, "showQuickPick")
        .resolves(undefined)

      await handler.showMenu()

      assert.ok(quickPickStub.calledOnce)
      const items = quickPickStub.firstCall.args[0] as any[]
      assert.ok(items.some((i) => i.id === "open"))
      assert.ok(items.some((i) => i.id === "dashboard"))
      assert.ok(items.some((i) => i.id === "more"))
    })

    test("offers unlink when the CLI reports a missing app", async () => {
      const { handler, actions } = createMenuHandler(config)
      const { run } = stubAppDetails()
      run
        .withArgs(sinon.match.any, ["apps", "get", config.app_id])
        .rejects(new CloudCliError("App not found.", "not_found"))
      sinon.stub(vscode.authentication, "getSession").resolves(mockSession)
      const warning = sinon
        .stub(vscode.window, "showWarningMessage")
        .resolves("Unlink" as any)

      await handler.showMenu()

      assert.deepStrictEqual(warning.args, [["App not found.", "Unlink"]])
      sinon.assert.calledOnceWithExactly(
        actions.unlinkProject as sinon.SinonStub,
        testWorkspaceUri,
      )
    })

    test("keeps the logs action available when the CLI is missing", async () => {
      const { handler, actions } = createMenuHandler(config)
      stubCloudCli().resolve.resolves(undefined)
      sinon.stub(vscode.authentication, "getSession").resolves(mockSession)
      const pick = sinon
        .stub(ui, "showQuickPick")
        .resolves({ id: "viewLogs" } as any)

      await handler.showMenu()

      assert.deepStrictEqual(
        pick.firstCall.args[0].map((item) => (item as { id?: string }).id),
        ["deploy", "viewLogs", "more"],
      )
      sinon.assert.calledOnce(actions.viewLogs as sinon.SinonStub)
    })

    test("opens logs panel when view logs selected", async () => {
      const { handler, actions } = createMenuHandler(config)
      stubAppDetails()

      sinon
        .stub(vscode.authentication, "getSession")
        .resolves(mockSession as any)
      sinon
        .stub(vscode.window, "showQuickPick")
        .resolves({ id: "viewLogs" } as any)

      await handler.showMenu()

      assert.ok((actions.viewLogs as sinon.SinonStub).calledOnce)
    })
  })

  suite("app menu", () => {
    test("opens app URL when open selected", async () => {
      const { handler } = createMenuHandler(config)
      stubAppDetails()

      sinon
        .stub(vscode.authentication, "getSession")
        .resolves(mockSession as any)
      sinon.stub(ui, "showQuickPick").resolves({ id: "open" } as any)
      const openStub = sinon.stub(vscode.env, "openExternal")

      await handler.showMenu()

      assert.ok(openStub.calledOnce)
      const openedUrl = new URL(openStub.firstCall.args[0].toString())
      assert.strictEqual(openedUrl.host, "test-app.example.com")
    })

    test("opens dashboard when dashboard selected", async () => {
      const { handler } = createMenuHandler(config)
      stubAppDetails()

      sinon
        .stub(vscode.authentication, "getSession")
        .resolves(mockSession as any)
      sinon
        .stub(vscode.window, "showQuickPick")
        .resolves({ id: "dashboard" } as any)
      const openStub = sinon.stub(vscode.env, "openExternal")

      await handler.showMenu()

      sinon.assert.calledOnce(openStub)
      assert.strictEqual(
        openStub.firstCall.args[0].toString(),
        "https://dashboard.staging.example.com/test-team/apps/test-app/general",
      )
    })

    test("shows more menu when more selected", async () => {
      const { handler } = createMenuHandler(config)
      stubAppDetails()

      sinon
        .stub(vscode.authentication, "getSession")
        .resolves(mockSession as any)
      const quickPickStub = sinon.stub(ui, "showQuickPick")
      // First call: main menu selects "more"
      quickPickStub.onFirstCall().resolves({ id: "more" } as any)
      // Second call: more menu
      quickPickStub.onSecondCall().resolves(undefined)

      await handler.showMenu()

      assert.strictEqual(quickPickStub.callCount, 2)
      const moreItems = quickPickStub.secondCall.args[0] as any[]
      assert.ok(moreItems.some((i) => i.id === "unlink"))
      assert.ok(moreItems.some((i) => i.id === "signout"))
    })
  })

  suite("more menu", () => {
    test("calls unlinkProject when unlink selected", async () => {
      const { handler, actions } = createMenuHandler(config)
      stubAppDetails()

      sinon
        .stub(vscode.authentication, "getSession")
        .resolves(mockSession as any)
      const quickPickStub = sinon.stub(ui, "showQuickPick")
      quickPickStub.onFirstCall().resolves({ id: "more" } as any)
      quickPickStub.onSecondCall().resolves({ id: "unlink" } as any)

      await handler.showMenu()

      assert.ok((actions.unlinkProject as sinon.SinonStub).calledOnce)
    })

    test("calls signOut when signout selected", async () => {
      const { handler, actions } = createMenuHandler(config)
      stubAppDetails()

      sinon
        .stub(vscode.authentication, "getSession")
        .resolves(mockSession as any)
      const quickPickStub = sinon.stub(ui, "showQuickPick")
      quickPickStub.onFirstCall().resolves({ id: "more" } as any)
      quickPickStub.onSecondCall().resolves({ id: "signout" } as any)

      await handler.showMenu()

      assert.ok((actions.signOut as sinon.SinonStub).calledOnce)
    })
  })
})
