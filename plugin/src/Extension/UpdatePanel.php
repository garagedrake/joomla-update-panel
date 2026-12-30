<?php

declare(strict_types=1);

namespace UpdatePanel\Plugin\Ajax\UpdatePanel\Extension;

defined('_JEXEC') or die;

use Joomla\CMS\Component\ComponentHelper;
use Joomla\CMS\Event\Plugin\AjaxEvent;
use Joomla\CMS\Extension\ExtensionHelper;
use Joomla\CMS\Plugin\CMSPlugin;
use Joomla\CMS\Updater\Updater;
use Joomla\CMS\Version;
use Joomla\Database\DatabaseAwareTrait;
use Joomla\Event\SubscriberInterface;

/**
 * Read-only Joomla 6 AJAX plugin that reports available core and extension updates,
 * including Joomla 6.1.4+ security severity levels (0-4) when present in #__updates.
 *
 * Endpoint:
 *   POST /index.php?option=com_ajax&plugin=updatepanel&group=ajax&format=json
 *   Header: X-UpdatePanel-Key: <secret_key>  (or Authorization: Bearer <key> or POST body "key")
 */
final class UpdatePanel extends CMSPlugin implements SubscriberInterface
{
    use DatabaseAwareTrait;

    private const PLUGIN_VERSION = '0.2.0';

    /**
     * @return array<string, string>
     */
    public static function getSubscribedEvents(): array
    {
        return [
            'onAjaxUpdatepanel' => 'onAjaxUpdatepanel',
        ];
    }

    public function onAjaxUpdatepanel(AjaxEvent $event): void
    {
        $app = $this->getApplication();

        // 1. Optional IP allowlist check (empty = allow all IPs)
        $allowedIpsRaw = trim((string) $this->params->get('allowed_ips', ''));
        if ($allowedIpsRaw !== '' && !$this->isClientIpAllowed($allowedIpsRaw)) {
            $app->setHeader('status', '403', true);
            $event->addResult([
                'ok' => false,
                'error' => 'ip_not_allowed',
                'message' => 'Åtkomst nekad: din IP-adress finns inte med i pluginens lista över tillåtna IP-adresser.',
            ]);
            return;
        }

        // 2. Mandatory secret key check
        $configuredKey = trim((string) $this->params->get('secret_key', ''));
        if ($configuredKey === '') {
            $app->setHeader('status', '403', true);
            $event->addResult([
                'ok' => false,
                'error' => 'missing_secret_key',
                'message' => 'Pluginen saknar en konfigurerad hemlig nyckel i Joomla admin.',
            ]);
            return;
        }

        $providedKey = $this->extractProvidedKey();
        if ($providedKey === '' || !hash_equals($configuredKey, $providedKey)) {
            $app->setHeader('status', '403', true);
            $event->addResult([
                'ok' => false,
                'error' => 'invalid_key',
                'message' => 'Ogiltig hemlig nyckel.',
            ]);
            return;
        }

        // 3. Trigger Joomla's native update check (read-only discovery)
        $input = $app->getInput();
        $cacheMinutes = max(0, (int) $this->params->get('cache_minutes', 0));
        $forceRefresh = $input->post->getInt('refresh', $input->getInt('refresh', 1)) === 1;
        $cacheTimeout = ($forceRefresh && $cacheMinutes === 0) ? 0 : ($cacheMinutes * 60);

        $warning = null;

        try {
            $updater = Updater::getInstance();
            $updater->findUpdates(0, $cacheTimeout, Updater::STABILITY_STABLE);

            $joomlaRecord = ExtensionHelper::getExtensionRecord('joomla', 'file');
            if ($joomlaRecord && !empty($joomlaRecord->extension_id)) {
                $updater->findUpdates((int) $joomlaRecord->extension_id, $cacheTimeout, Updater::STABILITY_STABLE);
            }
        } catch (\Throwable $e) {
            $warning = 'Kunde inte uppdatera alla uppdateringskällor: ' . $e->getMessage();
        }

        $currentCoreVersion = (new Version())->getShortVersion();
        $coreUpdate = [
            'current_version' => $currentCoreVersion,
            'update_available' => false,
            'new_version' => null,
            'infourl' => null,
            'security_level' => 0,
            'security_label' => 'none',
        ];
        $extensionUpdates = [];
        $maxSecurityLevel = 0;

        try {
            $db = $this->getDatabase();
            $columns = $db->getTableColumns('#__updates', false);
            $hasSecurityColumn = is_array($columns) && array_key_exists('security', $columns);

            $select = [
                $db->quoteName('u.update_id'),
                $db->quoteName('u.extension_id'),
                $db->quoteName('u.name'),
                $db->quoteName('u.element'),
                $db->quoteName('u.type'),
                $db->quoteName('u.folder'),
                $db->quoteName('u.version', 'new_version'),
                $db->quoteName('u.infourl'),
                $db->quoteName('u.detailsurl'),
                $db->quoteName('e.manifest_cache'),
            ];

            if ($hasSecurityColumn) {
                $select[] = $db->quoteName('u.security');
            }

            $query = $db->getQuery(true)
                ->select($select)
                ->from($db->quoteName('#__updates', 'u'))
                ->innerJoin(
                    $db->quoteName('#__extensions', 'e')
                    . ' ON ' . $db->quoteName('e.extension_id') . ' = ' . $db->quoteName('u.extension_id')
                )
                ->where($db->quoteName('u.extension_id') . ' > 0')
                ->order($db->quoteName('u.name') . ' ASC');

            $db->setQuery($query);
            $rows = $db->loadObjectList() ?: [];

            $seenExtensions = [];

            foreach ($rows as $row) {
                $newVersion = trim((string) ($row->new_version ?? ''));
                if ($newVersion === '') {
                    continue;
                }

                $securityLevel = $hasSecurityColumn
                    ? $this->normalizeSecurityLevel($row->security ?? null)
                    : 0;
                $securityLabel = $this->securityLabelForLevel($securityLevel);

                $isCore = ($row->type === 'file' && $row->element === 'joomla');

                if ($isCore) {
                    if (version_compare($newVersion, $currentCoreVersion, '>')) {
                        if (
                            !$coreUpdate['update_available']
                            || version_compare($newVersion, (string) $coreUpdate['new_version'], '>')
                        ) {
                            $coreUpdate['update_available'] = true;
                            $coreUpdate['new_version'] = $newVersion;
                            $coreUpdate['infourl'] = $row->infourl ?: null;
                            $coreUpdate['security_level'] = max($coreUpdate['security_level'], $securityLevel);
                            $coreUpdate['security_label'] = $this->securityLabelForLevel($coreUpdate['security_level']);
                        } elseif ($securityLevel > $coreUpdate['security_level']) {
                            $coreUpdate['security_level'] = $securityLevel;
                            $coreUpdate['security_label'] = $securityLabel;
                        }
                    }
                    continue;
                }

                $currentExtVersion = $this->extractInstalledVersion((string) ($row->manifest_cache ?? ''));
                if ($currentExtVersion !== null && version_compare($newVersion, $currentExtVersion, '<=')) {
                    continue;
                }

                $extId = (int) $row->extension_id;
                if (isset($seenExtensions[$extId])) {
                    $mergedSec = max($seenExtensions[$extId]['security_level'], $securityLevel);
                    if (version_compare($newVersion, $seenExtensions[$extId]['new_version'], '<=')) {
                        $seenExtensions[$extId]['security_level'] = $mergedSec;
                        $seenExtensions[$extId]['security_label'] = $this->securityLabelForLevel($mergedSec);
                        continue;
                    }
                    $securityLevel = $mergedSec;
                    $securityLabel = $this->securityLabelForLevel($mergedSec);
                }

                $seenExtensions[$extId] = [
                    'extension_id' => $extId,
                    'name' => (string) ($row->name ?: $row->element),
                    'element' => (string) $row->element,
                    'type' => (string) $row->type,
                    'folder' => (string) ($row->folder ?? ''),
                    'current_version' => $currentExtVersion ?? '?',
                    'new_version' => $newVersion,
                    'infourl' => $row->infourl ?: null,
                    'security_level' => $securityLevel,
                    'security_label' => $securityLabel,
                ];
            }

            $extensionUpdates = array_values($seenExtensions);
            usort(
                $extensionUpdates,
                static function (array $a, array $b): int {
                    $secCmp = $b['security_level'] <=> $a['security_level'];
                    if ($secCmp !== 0) {
                        return $secCmp;
                    }
                    return strcasecmp($a['name'], $b['name']);
                }
            );

            $maxSecurityLevel = $coreUpdate['update_available'] ? $coreUpdate['security_level'] : 0;
            foreach ($extensionUpdates as $ext) {
                if ($ext['security_level'] > $maxSecurityLevel) {
                    $maxSecurityLevel = $ext['security_level'];
                }
            }
        } catch (\Throwable $e) {
            $app->setHeader('status', '500', true);
            $event->addResult([
                'ok' => false,
                'error' => 'database_error',
                'message' => 'Kunde inte läsa uppdateringstabellen: ' . $e->getMessage(),
            ]);
            return;
        }

        $autoUpdate = $this->readAutoUpdateStatus();
        $yootheme = $this->readYoothemeStatus($extensionUpdates);

        $event->addResult([
            'ok' => true,
            'plugin_version' => self::PLUGIN_VERSION,
            'site_name' => (string) $app->get('sitename', ''),
            'php_version' => PHP_VERSION,
            'checked_at' => gmdate('c'),
            'warning' => $warning,
            'core' => $coreUpdate,
            'yootheme' => $yootheme,
            'auto_update' => $autoUpdate,
            'extensions' => $extensionUpdates,
            'max_security_level' => $maxSecurityLevel,
            'max_security_label' => $this->securityLabelForLevel($maxSecurityLevel),
            'total_updates' => ($coreUpdate['update_available'] ? 1 : 0) + count($extensionUpdates),
        ]);
    }

    /**
     * Read installed YOOtheme Pro version from #__extensions (read-only) with
     * templateDetails.xml fallback, merged with any pending update from #__updates.
     *
     * @param   array<int, array<string, mixed>>  $extensionUpdates
     *
     * @return  array<string, mixed>
     */
    private function readYoothemeStatus(array $extensionUpdates): array
    {
        $installed = false;
        $currentVersion = null;

        try {
            $db = $this->getDatabase();
            $query = $db->getQuery(true)
                ->select([
                    $db->quoteName('type'),
                    $db->quoteName('element'),
                    $db->quoteName('folder'),
                    $db->quoteName('manifest_cache'),
                ])
                ->from($db->quoteName('#__extensions'))
                ->where(
                    '('
                    . '(' . $db->quoteName('type') . ' = ' . $db->quote('package') . ' AND ' . $db->quoteName('element') . ' = ' . $db->quote('pkg_yootheme') . ')'
                    . ' OR (' . $db->quoteName('type') . ' = ' . $db->quote('template') . ' AND ' . $db->quoteName('element') . ' = ' . $db->quote('yootheme') . ')'
                    . ' OR (' . $db->quoteName('type') . ' = ' . $db->quote('plugin') . ' AND ' . $db->quoteName('folder') . ' = ' . $db->quote('system') . ' AND ' . $db->quoteName('element') . ' = ' . $db->quote('yootheme') . ')'
                    . ')'
                );

            $db->setQuery($query);
            $rows = $db->loadObjectList() ?: [];

            $priority = ['package' => 1, 'template' => 2, 'plugin' => 3];
            usort(
                $rows,
                static fn (object $a, object $b): int => ($priority[(string) $a->type] ?? 9) <=> ($priority[(string) $b->type] ?? 9)
            );

            foreach ($rows as $row) {
                $installed = true;
                $ver = $this->extractInstalledVersion((string) ($row->manifest_cache ?? ''));
                if ($ver !== null && $ver !== '') {
                    $currentVersion = $ver;
                    break;
                }
            }
        } catch (\Throwable) {
            // Fall through to filesystem manifest check
        }

        if ($currentVersion === null && defined('JPATH_SITE')) {
            $xmlPath = JPATH_SITE . '/templates/yootheme/templateDetails.xml';
            if (is_file($xmlPath) && is_readable($xmlPath)) {
                $installed = true;
                $xmlText = @file_get_contents($xmlPath);
                if (is_string($xmlText) && preg_match('/<version>\s*([^<\s]+)\s*<\/version>/i', $xmlText, $m)) {
                    $currentVersion = trim($m[1]);
                }
            }
        }

        $updateAvailable = false;
        $newVersion = null;
        $infourl = null;
        $securityLevel = 0;

        foreach ($extensionUpdates as $ext) {
            $el = strtolower((string) ($ext['element'] ?? ''));
            if ($el === 'pkg_yootheme' || $el === 'yootheme') {
                $installed = true;
                if (($currentVersion === null || $currentVersion === '') && !empty($ext['current_version']) && $ext['current_version'] !== '?') {
                    $currentVersion = (string) $ext['current_version'];
                }
                $candNew = (string) ($ext['new_version'] ?? '');
                if ($candNew !== '' && (!$updateAvailable || version_compare($candNew, (string) $newVersion, '>'))) {
                    $updateAvailable = true;
                    $newVersion = $candNew;
                    $infourl = $ext['infourl'] ?? null;
                }
                $securityLevel = max($securityLevel, (int) ($ext['security_level'] ?? 0));
            }
        }

        return [
            'installed' => $installed,
            'current_version' => $currentVersion,
            'update_available' => $updateAvailable,
            'new_version' => $newVersion,
            'infourl' => $infourl,
            'security_level' => $securityLevel,
            'security_label' => $this->securityLabelForLevel($securityLevel),
        ];
    }

    /**
     * Read Joomla 6 Automated Core Updates configuration from com_joomlaupdate params (read-only).
     * Never reads or exposes update_token.
     *
     * @return array<string, mixed>
     */
    private function readAutoUpdateStatus(): array
    {
        try {
            $params = ComponentHelper::getParams('com_joomlaupdate');
            $enabled = (int) $params->get('autoupdate', 0) === 1;
            $updatesource = (string) $params->get('updatesource', 'default');
            $minStability = (int) $params->get('minimum_stability', Updater::STABILITY_STABLE);
            $rawStatus = $params->get('autoupdate_status', 0);
            $registerStatus = is_numeric($rawStatus) ? (int) $rawStatus : 0;

            $eligibleChannel = ($updatesource === 'default' && $minStability === Updater::STABILITY_STABLE);

            if (!$enabled) {
                $state = 'disabled';
            } elseif (!$eligibleChannel) {
                $state = 'blocked';
            } elseif ($registerStatus === 2) {
                $state = 'active';
            } else {
                $state = 'pending';
            }

            return [
                'enabled' => $enabled && $eligibleChannel,
                'state' => $state,
                'register_status' => $registerStatus,
                'updatesource' => $updatesource,
                'minimum_stability' => $minStability,
            ];
        } catch (\Throwable) {
            return [
                'enabled' => null,
                'state' => 'unknown',
                'register_status' => null,
                'updatesource' => null,
                'minimum_stability' => null,
            ];
        }
    }

    private function normalizeSecurityLevel(mixed $raw): int
    {
        if ($raw === null || $raw === '') {
            return 0;
        }

        if (is_numeric($raw)) {
            $val = (int) $raw;
            return max(0, min(4, $val));
        }

        return match (strtolower(trim((string) $raw))) {
            'critical' => 4,
            'high' => 3,
            'moderate', 'medium' => 2,
            'low' => 1,
            default => 0,
        };
    }

    private function securityLabelForLevel(int $level): string
    {
        return match ($level) {
            4 => 'critical',
            3 => 'high',
            2 => 'moderate',
            1 => 'low',
            default => 'none',
        };
    }

    private function extractProvidedKey(): string
    {
        $input = $this->getApplication()->getInput();

        // 1. Preferred: X-UpdatePanel-Key HTTP header
        $headerKey = trim((string) $input->server->get('HTTP_X_UPDATEPANEL_KEY', '', 'raw'));
        if ($headerKey !== '') {
            return $headerKey;
        }

        // 2. Fallback: Authorization: Bearer <key>
        $authHeader = trim((string) $input->server->get('HTTP_AUTHORIZATION', '', 'raw'));
        if ($authHeader === '') {
            $authHeader = trim((string) $input->server->get('REDIRECT_HTTP_AUTHORIZATION', '', 'raw'));
        }
        if (stripos($authHeader, 'Bearer ') === 0) {
            $bearer = trim(substr($authHeader, 7));
            if ($bearer !== '') {
                return $bearer;
            }
        }

        // 3. Fallback for hosts stripping custom headers: POST body field "key"
        return trim((string) $input->post->get('key', '', 'raw'));
    }

    private function isClientIpAllowed(string $allowedIpsRaw): bool
    {
        $remoteIp = trim((string) $this->getApplication()->getInput()->server->get('REMOTE_ADDR', '', 'raw'));
        if ($remoteIp === '' || filter_var($remoteIp, FILTER_VALIDATE_IP) === false) {
            return false;
        }

        $entries = preg_split('/[\r\n,;]+/', $allowedIpsRaw) ?: [];
        $hasValidEntry = false;

        foreach ($entries as $entry) {
            $entry = trim($entry);
            if ($entry === '') {
                continue;
            }
            $hasValidEntry = true;

            if ($this->ipMatchesRule($remoteIp, $entry)) {
                return true;
            }
        }

        return !$hasValidEntry;
    }

    private function ipMatchesRule(string $ip, string $rule): bool
    {
        if (strpos($rule, '/') === false) {
            $ipBin = @inet_pton($ip);
            $ruleBin = @inet_pton($rule);
            return $ipBin !== false && $ruleBin !== false && $ipBin === $ruleBin;
        }

        [$subnet, $prefixStr] = explode('/', $rule, 2);
        if (!ctype_digit($prefixStr)) {
            return false;
        }

        $ipBin = @inet_pton($ip);
        $subnetBin = @inet_pton(trim($subnet));
        if ($ipBin === false || $subnetBin === false || strlen($ipBin) !== strlen($subnetBin)) {
            return false;
        }

        $prefix = (int) $prefixStr;
        $maxBits = strlen($ipBin) * 8;
        if ($prefix < 0 || $prefix > $maxBits) {
            return false;
        }

        $fullBytes = intdiv($prefix, 8);
        $remainingBits = $prefix % 8;

        if ($fullBytes > 0 && substr($ipBin, 0, $fullBytes) !== substr($subnetBin, 0, $fullBytes)) {
            return false;
        }

        if ($remainingBits === 0) {
            return true;
        }

        $mask = (0xFF << (8 - $remainingBits)) & 0xFF;
        return (ord($ipBin[$fullBytes]) & $mask) === (ord($subnetBin[$fullBytes]) & $mask);
    }

    private function extractInstalledVersion(string $manifestCache): ?string
    {
        if ($manifestCache === '') {
            return null;
        }

        $decoded = json_decode($manifestCache, true);
        if (!is_array($decoded) || empty($decoded['version'])) {
            return null;
        }

        return trim((string) $decoded['version']);
    }
}
