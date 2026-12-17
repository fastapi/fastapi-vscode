import * as assert from "node:assert"
import sinon from "sinon"
import * as vscode from "vscode"
import { ACCOUNT_ID, NAME, SESSION_ID } from "../../cloud/auth"
import { ConfigService } from "../../cloud/config"
import { CloudController } from "../../cloud/controller"
import type { App, Team } from "../../cloud/types"
import { DEFAULT_DASHBOARD_URL } from "../../env"
import { createMemento, stubCloudCli } from "../testUtils"

function createStatusBarStub() {
  return {
    text: "",
    command: "",
    show: sinon.stub(),
    hide: sinon.stub(),
    dispose: sinon.stub(),
  } as unknown as vscode.StatusBarItem
}

const mockSession = {
  accessToken: "test_token",
  id: SESSION_ID,
  account: { id: ACCOUNT_ID, label: NAME },
  scopes: [],
} as vscode.AuthenticationSession

function createController() {
  const statusBar = createStatusBarStub()
  const authProvider = { signOut: sinon.stub().resolves() }
  const configService = new ConfigService()

  const controller = new CloudController(
    authProvider,
    configService,
    DEFAULT_DASHBOARD_URL,
    statusBar,
    createMemento(),
  )

  return {
    controller,
    authProvider,
    configService,
    statusBar,
  }
}

const testTeam: Team = { id: "t1", name: "Test Team", slug: "test-team" }
const testApp: App = {
  id: "a1",
  slug: "test-app",
  url: "https://test-app.fastapicloud.dev",
  team_id: "t1",
}

async function initializeWithApp(deps: ReturnType<typeof createController>) {
  const workspaceRoot = vscode.Uri.file("/tmp/test")
  const workspaceFolder = {
    uri: workspaceRoot,
    name: "test",
    index: 0,
  }

  Object.defineProperty(vscode.workspace, "workspaceFolders", {
    value: [workspaceFolder],
    configurable: true,
  })

  sinon.stub(vscode.authentication, "getSession").resolves(mockSession as any)
  sinon.stub(deps.configService, "startWatching")
  sinon
    .stub(deps.configService, "getConfig")
    .resolves({ app_id: "a1", team_id: "t1", app_slug: testApp.slug })

  // Stub active editor to return a document in the workspace
  const activeEditor = {
    document: { uri: vscode.Uri.file("/tmp/test/file.py") },
  }
  Object.defineProperty(vscode.window, "activeTextEditor", {
    value: activeEditor,
    configurable: true,
  })
  sinon.stub(vscode.workspace, "getWorkspaceFolder").returns(workspaceFolder)

  await deps.controller.initialize()
  return workspaceRoot
}

function dispose(deps: ReturnType<typeof createController>) {
  deps.controller.dispose()
  deps.configService.dispose()
}

suite("cloud/controller", () => {
  teardown(() => sinon.restore())

  suite("status bar", () => {
    test("shows sign in text when not logged in", async () => {
      const deps = createController()
      const workspaceRoot = vscode.Uri.file("/tmp/test")
      const workspaceFolder = { uri: workspaceRoot, name: "test", index: 0 }

      Object.defineProperty(vscode.workspace, "workspaceFolders", {
        value: [workspaceFolder],
        configurable: true,
      })

      const activeEditor = {
        document: { uri: vscode.Uri.file("/tmp/test/file.py") },
      }
      Object.defineProperty(vscode.window, "activeTextEditor", {
        value: activeEditor,
        configurable: true,
      })
      sinon
        .stub(vscode.workspace, "getWorkspaceFolder")
        .returns(workspaceFolder)

      sinon.stub(vscode.authentication, "getSession").resolves(null as any)
      sinon.stub(deps.configService, "startWatching")

      await deps.controller.initialize()

      assert.strictEqual(
        deps.statusBar.text,
        "$(cloud) Sign into FastAPI Cloud",
      )

      dispose(deps)
    })

    test("shows setup text when logged in but no config", async () => {
      const deps = createController()
      const workspaceRoot = vscode.Uri.file("/tmp/test")
      const workspaceFolder = { uri: workspaceRoot, name: "test", index: 0 }

      Object.defineProperty(vscode.workspace, "workspaceFolders", {
        value: [workspaceFolder],
        configurable: true,
      })

      const activeEditor = {
        document: { uri: vscode.Uri.file("/tmp/test/file.py") },
      }
      Object.defineProperty(vscode.window, "activeTextEditor", {
        value: activeEditor,
        configurable: true,
      })
      sinon
        .stub(vscode.workspace, "getWorkspaceFolder")
        .returns(workspaceFolder)

      sinon
        .stub(vscode.authentication, "getSession")
        .resolves(mockSession as any)
      sinon.stub(deps.configService, "startWatching")
      sinon.stub(deps.configService, "getConfig").resolves(null)

      await deps.controller.initialize()

      assert.strictEqual(
        deps.statusBar.text,
        "$(rocket) Deploy to FastAPI Cloud",
      )

      dispose(deps)
    })

    test("shows the saved app slug without running the CLI", async () => {
      const deps = createController()
      const { resolve, run } = stubCloudCli()
      await initializeWithApp(deps)

      assert.strictEqual(deps.statusBar.text, "$(cloud) test-app")
      sinon.assert.notCalled(resolve)
      sinon.assert.notCalled(run)

      dispose(deps)
    })
  })

  suite("addWorkspaceFolder", () => {
    test("watches the added folder", async () => {
      const deps = createController()
      const newWorkspace = vscode.Uri.file("/tmp/new-workspace")

      sinon
        .stub(vscode.authentication, "getSession")
        .resolves(mockSession as any)
      sinon.stub(deps.configService, "startWatching")
      const getConfigStub = sinon.stub(deps.configService, "getConfig")
      getConfigStub.resolves({
        app_id: "a1",
        team_id: "t1",
        app_slug: testApp.slug,
      })

      await deps.controller.addWorkspaceFolder(newWorkspace)

      assert.ok(
        (deps.configService.startWatching as sinon.SinonStub).calledWith(
          newWorkspace,
        ),
      )

      dispose(deps)
    })
  })

  suite("dispose", () => {
    test("disposes session listener and status bar", () => {
      const deps = createController()
      const listenerDisposable = { dispose: sinon.stub() }
      const original = vscode.authentication.onDidChangeSessions
      Object.defineProperty(vscode.authentication, "onDidChangeSessions", {
        value: () => listenerDisposable,
        configurable: true,
      })

      deps.controller.showStatusBar()
      deps.controller.dispose()

      assert.ok(listenerDisposable.dispose.calledOnce)
      assert.ok((deps.statusBar.dispose as sinon.SinonStub).calledOnce)

      Object.defineProperty(vscode.authentication, "onDidChangeSessions", {
        value: original,
        configurable: true,
      })
    })
  })

  suite("multi-root workspaces", () => {
    test("linkProject runs the CLI in the selected workspace", async () => {
      const deps = createController()
      const workspace1 = vscode.Uri.file("/tmp/workspace1")
      const workspace2 = vscode.Uri.file("/tmp/workspace2")
      const workspaceFolder1 = { uri: workspace1, name: "workspace1", index: 0 }
      const workspaceFolder2 = { uri: workspace2, name: "workspace2", index: 1 }

      Object.defineProperty(vscode.workspace, "workspaceFolders", {
        value: [workspaceFolder1, workspaceFolder2],
        configurable: true,
      })

      const getSessionStub = sinon.stub(vscode.authentication, "getSession")
      getSessionStub.resolves(mockSession as any)

      sinon.stub(deps.configService, "startWatching")
      const getConfigStub = sinon.stub(deps.configService, "getConfig")
      getConfigStub.resolves(null)

      await deps.controller.initialize()

      // Active editor in workspace2
      const editor2 = {
        document: { uri: vscode.Uri.file("/tmp/workspace2/file.py") },
      }
      Object.defineProperty(vscode.window, "activeTextEditor", {
        value: editor2,
        configurable: true,
      })
      sinon
        .stub(vscode.workspace, "getWorkspaceFolder")
        .withArgs(editor2.document.uri)
        .returns(workspaceFolder2)

      // Mock QuickPick: first call for workspace folder, second for app
      const quickPickStub = sinon.stub(vscode.window, "showQuickPick")
      quickPickStub
        .onFirstCall()
        .resolves({ label: "workspace2", uri: workspace2 } as any)
      quickPickStub
        .onSecondCall()
        .resolves({ label: testApp.slug, app: testApp } as any)

      const { run } = stubCloudCli()
      run
        .withArgs(sinon.match.any, ["teams", "list"])
        .resolves({ data: { teams: [testTeam] } })
      run
        .withArgs(sinon.match.any, ["apps", "list", "--team-id", testTeam.id])
        .resolves({ data: { apps: [testApp] } })
      sinon
        .stub(vscode.window, "showInformationMessage")
        .resolves(undefined as any)

      // Update getConfig to return config after link
      getConfigStub
        .withArgs(workspace2)
        .resolves({ app_id: "a1", team_id: "t1", app_slug: testApp.slug })

      await deps.controller.linkProject()

      sinon.assert.calledWithExactly(
        run.lastCall,
        sinon.match({ cwd: workspace2.fsPath }),
        ["apps", "link", "--app-id", testApp.id, "--force"],
      )

      dispose(deps)
    })

    test("showMenu updates the status bar for the active workspace", async () => {
      const deps = createController()
      const workspace1 = vscode.Uri.file("/tmp/workspace1")
      const workspace2 = vscode.Uri.file("/tmp/workspace2")
      const workspaceFolder1 = { uri: workspace1, name: "workspace1", index: 0 }
      const workspaceFolder2 = { uri: workspace2, name: "workspace2", index: 1 }

      Object.defineProperty(vscode.workspace, "workspaceFolders", {
        value: [workspaceFolder1, workspaceFolder2],
        configurable: true,
      })

      sinon
        .stub(vscode.authentication, "getSession")
        .resolves(mockSession as any)
      sinon.stub(deps.configService, "startWatching")

      const getConfigStub = sinon.stub(deps.configService, "getConfig")
      // workspace1 has app, workspace2 doesn't
      getConfigStub
        .withArgs(workspace1)
        .resolves({ app_id: "a1", team_id: "t1" })
      getConfigStub.withArgs(workspace2).resolves(null)

      const { resolve, run } = stubCloudCli()
      run
        .withArgs(sinon.match.any, ["apps", "get", testApp.id])
        .resolves({ data: { app: testApp } })
      run
        .withArgs(sinon.match.any, ["teams", "get", testTeam.id])
        .resolves({ data: { team: testTeam } })

      // Active in workspace1 - shows app menu
      const editor1 = {
        document: { uri: vscode.Uri.file("/tmp/workspace1/file.py") },
      }
      Object.defineProperty(vscode.window, "activeTextEditor", {
        value: editor1,
        configurable: true,
      })
      const getWorkspaceFolderStub = sinon.stub(
        vscode.workspace,
        "getWorkspaceFolder",
      )
      getWorkspaceFolderStub
        .withArgs(editor1.document.uri)
        .returns(workspaceFolder1)

      await deps.controller.initialize()
      assert.strictEqual(deps.statusBar.text, "$(cloud) FastAPI Cloud")

      const quickPickStub = sinon.stub(vscode.window, "showQuickPick")
      quickPickStub.resolves(undefined)

      await deps.controller.showMenu()

      assert.strictEqual(deps.statusBar.text, "$(cloud) test-app")
      sinon.assert.calledOnceWithExactly(resolve, workspace1)
      const firstCall = quickPickStub.firstCall.args[0] as any[]
      assert.ok(firstCall.some((item: any) => item.id === "open"))

      // Switch to an unlinked folder and cancel its setup picker.
      const editor2 = {
        document: { uri: vscode.Uri.file("/tmp/workspace2/file.py") },
      }
      Object.defineProperty(vscode.window, "activeTextEditor", {
        value: editor2,
        configurable: true,
      })
      getWorkspaceFolderStub
        .withArgs(editor2.document.uri)
        .returns(workspaceFolder2)

      run
        .withArgs(sinon.match.any, ["teams", "list"])
        .resolves({ data: { teams: [testTeam] } })
      await deps.controller.showMenu()
      assert.deepStrictEqual(resolve.args, [[workspace1], [workspace2]])
      assert.ok(
        (quickPickStub.secondCall.args[0] as any[]).some(
          (item) => item.id === "create",
        ),
      )

      dispose(deps)
    })

    test("signOut shows the sign-in action", async () => {
      const deps = createController()
      const workspace1 = vscode.Uri.file("/tmp/workspace1")
      const workspace2 = vscode.Uri.file("/tmp/workspace2")
      const workspaceFolder1 = { uri: workspace1, name: "workspace1", index: 0 }
      const workspaceFolder2 = { uri: workspace2, name: "workspace2", index: 1 }

      Object.defineProperty(vscode.workspace, "workspaceFolders", {
        value: [workspaceFolder1, workspaceFolder2],
        configurable: true,
      })

      // Set up active editor
      const editor1 = {
        document: { uri: vscode.Uri.file("/tmp/workspace1/file.py") },
      }
      Object.defineProperty(vscode.window, "activeTextEditor", {
        value: editor1,
        configurable: true,
      })
      sinon
        .stub(vscode.workspace, "getWorkspaceFolder")
        .returns(workspaceFolder1)

      const getSessionStub = sinon.stub(vscode.authentication, "getSession")
      getSessionStub.resolves(mockSession as any)

      sinon.stub(deps.configService, "startWatching")
      sinon
        .stub(deps.configService, "getConfig")
        .resolves({ app_id: "a1", team_id: "t1", app_slug: testApp.slug })

      await deps.controller.initialize()

      // Verify workspaces are linked by checking status bar shows app
      assert.strictEqual(deps.statusBar.text, "$(cloud) test-app")

      sinon
        .stub(vscode.window, "showWarningMessage")
        .resolves("Sign Out" as any)
      deps.authProvider.signOut = sinon.stub().resolves()

      // After sign out, session is null
      getSessionStub.resolves(null as any)

      await deps.controller.signOut()

      assert.strictEqual(
        deps.statusBar.text,
        "$(cloud) Sign into FastAPI Cloud",
      )

      dispose(deps)
    })
  })
})
