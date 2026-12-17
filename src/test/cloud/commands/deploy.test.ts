import * as assert from "node:assert"
import sinon from "sinon"
import * as vscode from "vscode"
import { deploy } from "../../../cloud/commands/deploy"
import { ui } from "../../../cloud/ui/dialogs"
import { mockConfigService, stubCloudCli } from "../../testUtils"

const workspaceRoot = vscode.Uri.file("/test/workspace")
const config = { app_id: "app123", team_id: "team123", app_slug: "test-app" }
const dashboardUrl =
  "https://dashboard.fastapicloud.com/team/apps/test-app/deployments"

function createContext(root: vscode.Uri | null = workspaceRoot) {
  const configService = mockConfigService()
  configService.getConfig.resolves(config)
  return {
    workspaceRoot: root,
    configService,
    statusBarItem: { text: "" } as vscode.StatusBarItem,
  }
}

function stubDeployment() {
  sinon.stub(vscode.authentication, "getSession").resolves({
    accessToken: "test-token",
    account: { id: "test-id", label: "test-user" },
    id: "session-id",
    scopes: [],
  })
  const cli = stubCloudCli()
  cli.run.resolves({
    data: { dashboard_url: dashboardUrl },
  })
  const context = createContext()
  const showInfo = sinon.stub(ui, "showInformationMessage").resolves()
  const showError = sinon.stub(ui, "showErrorMessage").resolves()
  const open = sinon.stub(vscode.env, "openExternal").resolves(true)
  return { context, cli, showInfo, showError, open }
}

suite("cloud/commands/deploy", () => {
  teardown(() => sinon.restore())

  test("shows error message when no workspace folder", async () => {
    const showError = sinon.stub(ui, "showErrorMessage")

    assert.strictEqual(await deploy(createContext(null)), undefined)
    sinon.assert.calledOnceWithExactly(showError, "No workspace folder open")
  })

  test("prompts sign in when no session", async () => {
    sinon.stub(vscode.authentication, "getSession").resolves(undefined)
    sinon.stub(ui, "showErrorMessage").resolves("Sign In")
    const execute = sinon.stub(vscode.commands, "executeCommand").resolves()

    assert.strictEqual(await deploy(createContext()), undefined)
    sinon.assert.calledOnceWithExactly(execute, "fastapi-vscode.signIn")
  })

  test("stops before app setup when the CLI is unavailable", async () => {
    const { context, cli } = stubDeployment()
    cli.resolve.resolves(undefined)

    assert.strictEqual(await deploy(context), undefined)
    sinon.assert.notCalled(context.configService.getConfig)
    sinon.assert.notCalled(cli.run)
  })

  test("prompts for an app and deploys the selected app on first use", async () => {
    const { context, cli } = stubDeployment()
    context.configService.getConfig.resolves(null)
    const team = { id: config.team_id, name: "Test Team", slug: "test-team" }
    const app = {
      id: config.app_id,
      slug: config.app_slug,
      team_id: team.id,
      url: "https://app.example.com",
    }
    cli.run
      .withArgs(sinon.match.any, ["teams", "list"])
      .resolves({ data: { teams: [team] } })
    cli.run
      .withArgs(sinon.match.any, ["apps", "list", "--team-id", team.id])
      .resolves({ data: { apps: [app] } })
    const pick = sinon.stub(ui, "showQuickPick")
    pick
      .onFirstCall()
      .resolves({ label: "Link Existing App", id: "link" } as any)
    pick.onSecondCall().resolves({ label: app.slug, app } as any)

    assert.strictEqual(await deploy(context), app.id)
    sinon.assert.calledOnceWithExactly(
      context.configService.writeConfig,
      workspaceRoot,
      config,
    )
    assert.deepStrictEqual(cli.run.lastCall.args[1], [
      "deploy",
      "--app-id",
      app.id,
    ])
  })

  test("finishes the upload before the user selects the dashboard action", async () => {
    const { context, cli, showInfo, showError, open } = stubDeployment()
    let selectAction!: (action: string) => void
    const notification = new Promise<string>((resolve) => {
      selectAction = resolve
    })
    showInfo.returns(notification)

    const result = await Promise.race([
      deploy(context),
      new Promise<void>((resolve) => setImmediate(resolve)),
    ])
    assert.strictEqual(result, config.app_id)
    sinon.assert.calledOnceWithExactly(cli.resolve, workspaceRoot)
    sinon.assert.calledOnceWithExactly(
      cli.run,
      sinon.match({ cwd: workspaceRoot.fsPath }),
      ["deploy", "--app-id", config.app_id],
      { timeout: 0 },
    )
    sinon.assert.calledOnceWithExactly(
      showInfo,
      "Upload complete",
      "View Dashboard",
    )
    sinon.assert.notCalled(showError)
    sinon.assert.notCalled(open)

    selectAction("View Dashboard")
    await notification
    sinon.assert.calledOnceWithExactly(open, vscode.Uri.parse(dashboardUrl))
  })

  test("shows the CLI archive-size rejection without reporting an upload", async () => {
    const { context, cli, showInfo, showError } = stubDeployment()
    const reason =
      "The archive is too large. Exclude files with .fastapicloudignore."
    cli.run.rejects(new Error(reason))

    assert.strictEqual(await deploy(context), undefined)
    sinon.assert.calledOnceWithExactly(showError, `Deploy failed: ${reason}`)
    sinon.assert.notCalled(showInfo)
  })
})
