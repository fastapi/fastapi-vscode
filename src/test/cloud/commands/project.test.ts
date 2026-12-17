import * as assert from "node:assert"
import sinon from "sinon"
import * as vscode from "vscode"
import { linkProject, unlinkProject } from "../../../cloud/commands/project"
import type { App, Team } from "../../../cloud/types"
import { stubCloudCli } from "../../testUtils"

const testTeam: Team = { id: "t1", name: "Test Team", slug: "test-team" }
const testApp: App = {
  id: "a1",
  slug: "test-app",
  url: "https://test-app.fastapicloud.dev",
  team_id: "t1",
}
const testApp2: App = {
  id: "a2",
  slug: "test-app-2",
  url: "https://test-app-2.fastapicloud.dev",
  team_id: "t1",
}

suite("cloud/commands/project", () => {
  teardown(() => sinon.restore())

  suite("linkProject", () => {
    test("shows error without workspace folder", async () => {
      Object.defineProperty(vscode.workspace, "workspaceFolders", {
        value: undefined,
        configurable: true,
      })

      const errorStub = sinon.stub(vscode.window, "showErrorMessage")

      await linkProject()

      assert.ok(errorStub.calledOnceWith("No workspace folder open"))
    })

    test("links project when team and app selected", async () => {
      const workspaceRoot = vscode.Uri.file("/tmp/test")
      const workspaceFolder = { uri: workspaceRoot, name: "test", index: 0 }

      Object.defineProperty(vscode.workspace, "workspaceFolders", {
        value: [workspaceFolder],
        configurable: true,
      })

      sinon.stub(vscode.window, "showQuickPick").resolves({
        label: testApp.slug,
        description: testApp.url,
        app: testApp,
      } as any)

      const { resolve, run } = stubCloudCli()
      run
        .withArgs(sinon.match.any, ["teams", "list"])
        .resolves({ data: { teams: [testTeam] } })
      run
        .withArgs(sinon.match.any, ["apps", "list", "--team-id", testTeam.id])
        .resolves({ data: { apps: [testApp] } })
      sinon
        .stub(vscode.window, "showInformationMessage")
        .resolves(undefined as any)

      const result = await linkProject(workspaceRoot)

      sinon.assert.calledOnceWithExactly(resolve, workspaceRoot)
      sinon.assert.calledWithExactly(
        run.lastCall,
        sinon.match({ cwd: workspaceRoot.fsPath }),
        ["apps", "link", "--app-id", testApp.id, "--force"],
      )
      assert.strictEqual(result?.toString(), workspaceRoot.toString())
    })

    test("returns null when team selection cancelled", async () => {
      const workspaceRoot = vscode.Uri.file("/tmp/test")
      const workspaceFolder = { uri: workspaceRoot, name: "test", index: 0 }

      Object.defineProperty(vscode.workspace, "workspaceFolders", {
        value: [workspaceFolder],
        configurable: true,
      })

      sinon.stub(vscode.window, "showQuickPick").resolves(undefined)

      const { run } = stubCloudCli()
      run.withArgs(sinon.match.any, ["teams", "list"]).resolves({
        data: {
          teams: [testTeam, { id: "t2", name: "Team 2", slug: "team-2" }],
        },
      })
      const result = await linkProject(workspaceRoot)

      sinon.assert.calledOnce(run)
      assert.strictEqual(result, null)
    })

    test("returns null when app selection cancelled", async () => {
      const workspaceRoot = vscode.Uri.file("/tmp/test")
      const workspaceFolder = { uri: workspaceRoot, name: "test", index: 0 }

      Object.defineProperty(vscode.workspace, "workspaceFolders", {
        value: [workspaceFolder],
        configurable: true,
      })

      sinon.stub(vscode.window, "showQuickPick").resolves(undefined)

      const { run } = stubCloudCli()
      run
        .withArgs(sinon.match.any, ["teams", "list"])
        .resolves({ data: { teams: [testTeam] } })
      run
        .withArgs(sinon.match.any, ["apps", "list", "--team-id", testTeam.id])
        .resolves({ data: { apps: [testApp] } })
      const result = await linkProject(workspaceRoot)

      sinon.assert.calledTwice(run)
      assert.strictEqual(result, null)
    })
  })

  suite("unlinkProject", () => {
    test("shows error without workspace folder", async () => {
      Object.defineProperty(vscode.workspace, "workspaceFolders", {
        value: undefined,
        configurable: true,
      })

      const errorStub = sinon.stub(vscode.window, "showErrorMessage")
      const getConfig = async () => null

      await unlinkProject(getConfig)

      assert.ok(errorStub.calledOnceWith("No workspace folder open"))
    })

    test("unlinks when confirmed", async () => {
      const workspaceRoot = vscode.Uri.file("/tmp/test")
      const workspaceFolder = { uri: workspaceRoot, name: "test", index: 0 }

      Object.defineProperty(vscode.workspace, "workspaceFolders", {
        value: [workspaceFolder],
        configurable: true,
      })

      const getConfig = async () => ({
        app_id: testApp.id,
        team_id: testTeam.id,
        app_slug: testApp.slug,
      })

      sinon.stub(vscode.window, "showWarningMessage").resolves("Unlink" as any)
      const { resolve, run } = stubCloudCli()
      const result = await unlinkProject(getConfig, workspaceRoot)

      sinon.assert.calledOnceWithExactly(resolve, workspaceRoot)
      sinon.assert.calledOnceWithExactly(
        run,
        sinon.match({ cwd: workspaceRoot.fsPath }),
        ["apps", "unlink"],
      )
      assert.strictEqual(result?.toString(), workspaceRoot.toString())
    })

    test("shows a failed unlink without reporting success", async () => {
      const workspaceRoot = vscode.Uri.file("/tmp/test")
      const getConfig = async () => null
      sinon.stub(vscode.window, "showWarningMessage").resolves("Unlink" as any)
      const { run } = stubCloudCli()
      const reason = "No FastAPI Cloud app is linked to this folder."
      run.rejects(new Error(reason))
      const showError = sinon.stub(vscode.window, "showErrorMessage").resolves()

      assert.strictEqual(await unlinkProject(getConfig, workspaceRoot), null)
      assert.deepStrictEqual(showError.args, [
        [`Failed to unlink app: ${reason}`],
      ])
    })

    test("returns null when cancelled", async () => {
      const workspaceRoot = vscode.Uri.file("/tmp/test")
      const workspaceFolder = { uri: workspaceRoot, name: "test", index: 0 }

      Object.defineProperty(vscode.workspace, "workspaceFolders", {
        value: [workspaceFolder],
        configurable: true,
      })

      const getConfig = async () => ({
        app_id: testApp.id,
        team_id: testTeam.id,
        app_slug: testApp.slug,
      })

      sinon.stub(vscode.window, "showWarningMessage").resolves(undefined as any)
      const { resolve, run } = stubCloudCli()
      const result = await unlinkProject(getConfig, workspaceRoot)

      sinon.assert.notCalled(resolve)
      sinon.assert.notCalled(run)
      assert.strictEqual(result, null)
    })

    test("only shows linked folders in picker for multi-root workspace", async () => {
      const workspace1 = vscode.Uri.file("/tmp/workspace1")
      const workspace2 = vscode.Uri.file("/tmp/workspace2")
      const workspace3 = vscode.Uri.file("/tmp/workspace3")
      const workspaceFolder1 = { uri: workspace1, name: "workspace1", index: 0 }
      const workspaceFolder2 = { uri: workspace2, name: "workspace2", index: 1 }
      const workspaceFolder3 = { uri: workspace3, name: "workspace3", index: 2 }

      Object.defineProperty(vscode.workspace, "workspaceFolders", {
        value: [workspaceFolder1, workspaceFolder2, workspaceFolder3],
        configurable: true,
      })

      const getConfig = async (uri: vscode.Uri) => {
        if (uri.toString() === workspace1.toString()) {
          return {
            app_id: testApp.id,
            team_id: testTeam.id,
            app_slug: testApp.slug,
          }
        }
        if (uri.toString() === workspace2.toString()) {
          return {
            app_id: testApp2.id,
            team_id: testTeam.id,
            app_slug: testApp2.slug,
          }
        }
        return null
      }

      const quickPickStub = sinon.stub(vscode.window, "showQuickPick")
      quickPickStub.resolves({ label: "workspace2", uri: workspace2 } as any)

      sinon.stub(vscode.window, "showWarningMessage").resolves("Unlink" as any)
      const { resolve } = stubCloudCli()

      await unlinkProject(getConfig)

      // Verify picker was called with only workspace1 and workspace2
      assert.ok(quickPickStub.calledOnce)
      const items = quickPickStub.firstCall.args[0] as any[]
      assert.strictEqual(items.length, 2)
      assert.strictEqual(items[0].label, "workspace1")
      assert.strictEqual(items[1].label, "workspace2")

      sinon.assert.calledOnceWithExactly(resolve, workspace2)
    })

    test("uses 'this app' label when config has no slug", async () => {
      const workspaceRoot = vscode.Uri.file("/tmp/test")
      const workspaceFolder = { uri: workspaceRoot, name: "test", index: 0 }

      Object.defineProperty(vscode.workspace, "workspaceFolders", {
        value: [workspaceFolder],
        configurable: true,
      })

      const getConfig = async () => ({
        app_id: testApp.id,
        team_id: testTeam.id,
      })

      const warningStub = sinon
        .stub(vscode.window, "showWarningMessage")
        .resolves("Unlink" as any)
      stubCloudCli()

      await unlinkProject(getConfig, workspaceRoot)

      assert.ok(warningStub.calledOnce)
      assert.ok(warningStub.firstCall.args[0].includes("this app"))
    })
  })
})
