import * as assert from "node:assert"
import sinon from "sinon"
import * as vscode from "vscode"
import { deploy } from "../../../cloud/commands/deploy"
import { DeploymentStatus } from "../../../cloud/types"
import { ui } from "../../../cloud/ui/dialogs"
import {
  mockApiService,
  mockConfigService,
  stubCloudCli,
} from "../../testUtils"

const workspaceRoot = vscode.Uri.file("/test/workspace")
const config = { app_id: "app123", team_id: "team123", app_slug: "test-app" }
const deployment = {
  id: "deploy123",
  slug: "deploy-slug",
  status: DeploymentStatus.success,
  url: "https://app.example.com",
  dashboard_url:
    "https://dashboard.fastapicloud.com/team/apps/test-app/deployments",
}

function createContext(root: vscode.Uri | null = workspaceRoot) {
  const configService = mockConfigService()
  configService.getConfig.resolves(config)
  return {
    workspaceRoot: root,
    configService,
    apiService: mockApiService(),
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
    data: {
      deployment_id: deployment.id,
      dashboard_url: deployment.dashboard_url,
    },
  })
  const context = createContext()
  context.apiService.getDeployment.resolves(deployment)
  const showInfo = sinon.stub(ui, "showInformationMessage").resolves()
  const showError = sinon.stub(ui, "showErrorMessage").resolves()
  const open = sinon.stub(vscode.env, "openExternal").resolves(true)
  return { context, cli, showInfo, showError, open }
}

suite("cloud/commands/deploy", () => {
  teardown(() => sinon.restore())

  test("shows error message when no workspace folder", async () => {
    const showError = sinon.stub(ui, "showErrorMessage")

    assert.strictEqual(await deploy(createContext(null)), false)
    sinon.assert.calledOnceWithExactly(showError, "No workspace folder open")
  })

  test("prompts sign in when no session", async () => {
    sinon.stub(vscode.authentication, "getSession").resolves(undefined)
    sinon.stub(ui, "showErrorMessage").resolves("Sign In")
    const execute = sinon.stub(vscode.commands, "executeCommand").resolves()

    assert.strictEqual(await deploy(createContext()), false)
    sinon.assert.calledOnceWithExactly(execute, "fastapi-vscode.signIn")
  })

  test("stops before app setup when the CLI is unavailable", async () => {
    const { context, cli } = stubDeployment()
    cli.resolve.resolves(undefined)

    assert.strictEqual(await deploy(context), false)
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
      url: deployment.url,
    }
    context.apiService.getTeams.resolves([team])
    context.apiService.getApps.resolves([app])
    const pick = sinon.stub(ui, "showQuickPick")
    pick
      .onFirstCall()
      .resolves({ label: "Link Existing App", id: "link" } as any)
    pick.onSecondCall().resolves({ label: app.slug, app } as any)

    assert.strictEqual(await deploy(context), true)
    sinon.assert.calledOnceWithExactly(
      context.configService.writeConfig,
      workspaceRoot,
      config,
    )
    assert.deepStrictEqual(cli.run.firstCall.args[1], [
      "deploy",
      "--app-id",
      app.id,
      "--no-wait",
    ])
  })

  test("runs the CLI in the selected folder and opens the deployed app", async () => {
    const { context, cli, showInfo, open } = stubDeployment()
    showInfo.resolves("Open App")

    assert.strictEqual(await deploy(context), true)
    sinon.assert.calledOnceWithExactly(cli.resolve, workspaceRoot)
    sinon.assert.calledOnceWithExactly(
      cli.run,
      sinon.match({ cwd: workspaceRoot.fsPath }),
      ["deploy", "--app-id", config.app_id, "--no-wait"],
      { timeout: 600_000 },
    )
    sinon.assert.calledOnceWithExactly(
      context.apiService.getDeployment,
      deployment.id,
    )
    sinon.assert.calledOnceWithExactly(
      showInfo,
      "Deployed successfully!",
      "Open App",
      "View Dashboard",
    )
    sinon.assert.calledOnceWithExactly(open, vscode.Uri.parse(deployment.url))
  })

  test("shows the archive-size rejection from the CLI before polling", async () => {
    const { context, cli, showError } = stubDeployment()
    const reason =
      "The archive is too large. Exclude files with .fastapicloudignore."
    cli.run.rejects(new Error(reason))

    assert.strictEqual(await deploy(context), false)
    sinon.assert.calledOnceWithExactly(showError, `Deploy failed: ${reason}`)
    sinon.assert.notCalled(context.apiService.getDeployment)
  })

  test("reports an archive that the builder rejected and links to the dashboard", async () => {
    const { context, showError, open } = stubDeployment()
    context.apiService.getDeployment.resolves({
      ...deployment,
      status: DeploymentStatus.extracting_failed_archive_too_large,
    })
    showError.resolves("View Dashboard")

    assert.strictEqual(await deploy(context), false)
    sinon.assert.calledOnceWithExactly(
      showError,
      "The extracted archive is too large. Exclude files with .fastapicloudignore.",
      "View Dashboard",
    )
    sinon.assert.calledOnceWithExactly(
      open,
      vscode.Uri.parse(deployment.dashboard_url),
    )
  })

  test("keeps the dashboard link when polling times out after upload", async () => {
    const clock = sinon.useFakeTimers({ shouldClearNativeTimers: true })
    const { context, showInfo, showError, open } = stubDeployment()
    context.apiService.getDeployment.resolves({
      ...deployment,
      status: DeploymentStatus.building,
    })
    showInfo.resolves("View Dashboard")

    const result = deploy(context)
    await clock.tickAsync(600_000)

    assert.strictEqual(await result, false)
    assert.strictEqual(
      context.statusBarItem.text,
      "$(cloud) Deployment uploaded",
    )
    sinon.assert.notCalled(showError)
    sinon.assert.calledOnceWithExactly(
      open,
      vscode.Uri.parse(deployment.dashboard_url),
    )
  })
})
