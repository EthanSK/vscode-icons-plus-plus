import packageJson from '../../../package.json';
import { ErrorHandler } from '../common/errorHandler';
import {
  existsAsync,
  readFileAsync,
  renameAsync,
  writeFileAsync,
} from '../common/fsAsync';
import { ConfigManager } from '../configuration/configManager';
import { constants } from '../constants';
import * as models from '../models';
import { IPackageManifest } from '../models/packageManifest';
import { Utils } from '../utils';
import { INxAnalysis } from '../nx/nxProjectIcons';
import { applyNxIcons } from '../nx/applyNxIcons';
import { SharedNxAnalysis } from '../nx/sharedNxAnalysis';
import { CustomsMerger } from './customsMerger';
import { ManifestBuilder } from './manifestBuilder';
import { extensions as extFiles } from './supportedExtensions';
import { extensions as extFolders } from './supportedFolders';

export class IconsGenerator implements models.IIconsGenerator {
  public nxAnalysis?: INxAnalysis;
  public sharedNxAnalysis?: SharedNxAnalysis;
  private readonly manifest: IPackageManifest;
  private affectedPresets: models.IPresets;

  constructor(
    private vscodeManager?: models.IVSCodeManager,
    private configManager?: models.IConfigManager,
  ) {
    this.manifest = packageJson as IPackageManifest;
    // register event listener for configuration changes
    if (this.vscodeManager) {
      this.vscodeManager.workspace.onDidChangeConfiguration(
        // eslint-disable-next-line @typescript-eslint/unbound-method
        this.didChangeConfigurationListener,
        this,
        this.vscodeManager.context.subscriptions,
      );
    }
  }

  /** Generates and writes from the latest combined evidence while holding the shared lock. — GPT-6.1 Sol */
  public async updateIconsManifest(
    files?: models.IFileCollection,
    folders?: models.IFolderCollection,
    projectDetectionResults?: models.IProjectDetectionResult[],
  ): Promise<void> {
    const update = async (analysis?: INxAnalysis): Promise<void> => {
      if (analysis) {
        this.nxAnalysis = analysis;
      }
      await this.persist(
        await this.generateIconsManifest(
          files,
          folders,
          projectDetectionResults,
        ),
      );
    };
    if (this.sharedNxAnalysis) {
      await this.sharedNxAnalysis.update(update);
    } else {
      await update();
    }
  }

  public async generateIconsManifest(
    files?: models.IFileCollection,
    folders?: models.IFolderCollection,
    projectDetectionResults?: models.IProjectDetectionResult[],
  ): Promise<models.IIconManifest> {
    // default icons manifest
    if (!files && !folders) {
      return ManifestBuilder.buildManifest(extFiles, extFolders);
    }

    // customs merged icons manifest
    if (!this.configManager) {
      throw new ReferenceError(`'configManager' not set to an instance`);
    }
    const vsiconsConfig = this.configManager.vsicons;
    const mergedCollection = await CustomsMerger.merge(
      files,
      extFiles,
      folders,
      extFolders,
      this.nxAnalysis?.active
        ? { ...vsiconsConfig.presets, angular: false, nestjs: false }
        : vsiconsConfig.presets,
      this.nxAnalysis?.active
        ? [
            { project: models.Projects.angular, value: false, apply: true },
            { project: models.Projects.nestjs, value: false, apply: true },
          ]
        : projectDetectionResults,
      this.affectedPresets,
    );
    const customIconsDirPath = await this.configManager.getCustomIconsDirPath(
      vsiconsConfig.customIconFolderPath,
    );
    const manifest = await ManifestBuilder.buildManifest(
      mergedCollection.files,
      mergedCollection.folders,
      customIconsDirPath,
    );

    // apply non icons related config settings
    manifest.vscode.hidesExplorerArrows =
      vsiconsConfig.presets.hideExplorerArrows;

    if (this.nxAnalysis?.active) {
      const frameworkManifest = async (
        framework: 'ng_' | 'nest_',
      ): Promise<models.IIconSchema> => {
        const supported = extFiles.supported.map(file => ({
          ...file,
          disabled:
            file.icon.startsWith(framework) && !file.icon.endsWith('2')
              ? false
              : file.disabled,
        }));
        return (
          await ManifestBuilder.buildManifest(
            { ...extFiles, supported },
            extFolders,
            customIconsDirPath,
          )
        ).vscode;
      };
      // ManifestBuilder holds path state; keep builds sequential.
      const angular = await frameworkManifest('ng_');
      const nestjs = await frameworkManifest('nest_');
      applyNxIcons(
        manifest.vscode,
        this.nxAnalysis,
        angular,
        nestjs,
        files?.supported,
      );
    }
    return manifest;
  }

  public async persist(
    iconsManifest: models.IIconManifest,
    updatePackageJson = false,
  ): Promise<void> {
    await this.writeIconsManifestToFile(
      constants.iconsManifest.filename,
      iconsManifest.vscode,
      ConfigManager.sourceDir,
      constants.extension.name,
    );
    await this.writeIconsManifestToFile(
      constants.iconsManifest.zedFilename,
      iconsManifest.zed,
      ConfigManager.sourceDir,
      constants.extension.zedName,
    );

    if (!updatePackageJson) {
      return;
    }
    return this.updatePackageJson();
  }

  private async writeIconsManifestToFile(
    iconsFilename: string,
    iconsManifest: models.IIconSchema | models.IZedIconSchema,
    outDir: string,
    extensionName: string,
  ): Promise<void> {
    try {
      const dirExists = await existsAsync(outDir);
      if (!dirExists) {
        await Utils.createDirectoryRecursively(outDir);
      }

      const filename = Utils.pathUnixJoin(outDir, iconsFilename);
      const content = JSON.stringify(
        iconsManifest,
        null,
        constants.environment.production ? 0 : 2,
      );
      if (
        (await existsAsync(filename)) &&
        (await readFileAsync(filename, 'utf8')) === content
      ) {
        return;
      }
      const temporaryFilename = `${filename}.${process.pid}.tmp`;
      await writeFileAsync(temporaryFilename, content);
      await renameAsync(temporaryFilename, filename); // A theme reload must see complete JSON; unchanged associations do not need another disk write or reload. — GPT-6.1 Sol

      console.info(
        `[${extensionName}] Icons manifest file successfully generated!`,
      );
    } catch (error: unknown) {
      ErrorHandler.logError(error);
    }
  }

  private async updatePackageJson(): Promise<void> {
    const sourceDirRelativePath = await Utils.getRelativePath(
      ConfigManager.rootDir,
      ConfigManager.sourceDir,
    );

    const entryFilename = constants.environment.production
      ? constants.extension.distEntryFilename
      : '';
    const entryPath = `${sourceDirRelativePath}${entryFilename}`;
    const oldMainPath = this.manifest.main;
    const mainPathChanged = oldMainPath && oldMainPath !== entryPath;

    const uninstallEntryFilename = constants.environment.production
      ? constants.extension.uninstallEntryFilename
      : 'uninstall.js';
    const uninstallEntryPath = `node ./${sourceDirRelativePath}${uninstallEntryFilename}`;
    const oldUninstallScriptPath = this.manifest.scripts['vscode:uninstall'];
    const uninstallScriptPathChanged =
      oldUninstallScriptPath && oldUninstallScriptPath !== uninstallEntryPath;

    const iconsDirRelativePath = `${sourceDirRelativePath}${constants.iconsManifest.filename}`;
    const iconTheme = this.manifest.contributes.iconThemes[0];
    const oldIconsThemesPath = iconTheme.path;
    const iconThemePathChanged =
      oldIconsThemesPath && oldIconsThemesPath !== iconsDirRelativePath;

    if (
      !iconThemePathChanged &&
      !mainPathChanged &&
      !uninstallScriptPathChanged
    ) {
      return;
    }
    const replacer = (rawText: string[]): string[] => {
      // update 'contributes.iconTheme.path'
      let predicate = (line: string): boolean => line.includes('"path"');
      let lineIndex = rawText.findIndex(predicate);
      if (lineIndex > -1) {
        rawText[lineIndex] = rawText[lineIndex].replace(
          oldIconsThemesPath,
          iconsDirRelativePath,
        );
        console.info(
          `[${constants.extension.name}] Icons path in 'package.json' updated`,
        );
      }
      // update 'main'
      predicate = (line: string): boolean => line.includes('"main"');
      lineIndex = rawText.findIndex(predicate);
      if (lineIndex > -1) {
        rawText[lineIndex] = rawText[lineIndex].replace(
          this.manifest.main,
          entryPath,
        );
        console.info(
          `[${constants.extension.name}] Entrypoint in 'package.json' updated`,
        );
      }
      // update 'vscode:uninstall' script
      predicate = (line: string): boolean =>
        line.includes('"vscode:uninstall"');
      lineIndex = rawText.findIndex(predicate);
      if (lineIndex > -1) {
        rawText[lineIndex] = rawText[lineIndex].replace(
          this.manifest.scripts['vscode:uninstall'],
          uninstallEntryPath,
        );
        console.info(
          `[${constants.extension.name}] Script 'vscode:uninstall' in 'package.json' updated`,
        );
      }
      return rawText;
    };
    try {
      await Utils.updateFile(
        Utils.pathUnixJoin(ConfigManager.rootDir, 'package.json'),
        replacer,
      );
    } catch (error: unknown) {
      ErrorHandler.logError(error);
    }
  }

  private didChangeConfigurationListener(
    e: models.IVSCodeConfigurationChangeEvent,
  ): void {
    this.affectedPresets = {
      angular: e.affectsConfiguration(constants.vsicons.presets.angular),
      nestjs: e.affectsConfiguration(constants.vsicons.presets.nestjs),
      jsOfficial: false,
      tsOfficial: false,
      jsonOfficial: false,
      foldersAllDefaultIcon: false,
      hideExplorerArrows: false,
      hideFolders: false,
      yamlOfficial: false,
    };
  }
}
