<?php

declare(strict_types=1);

namespace UpdatePanel\Plugin\Ajax\UpdatePanel\Extension;

defined('_JEXEC') or die;

use Joomla\CMS\Event\Plugin\AjaxEvent;
use Joomla\CMS\Extension\ExtensionHelper;
use Joomla\CMS\Plugin\CMSPlugin;
use Joomla\CMS\Updater\Updater;
use Joomla\CMS\Version;
use Joomla\Database\DatabaseAwareTrait;
use Joomla\Event\SubscriberInterface;

/**
 * Read-only Joomla 6 AJAX plugin that reports available core and extension updates.
 *
 * Endpoint:
 *   POST /index.php?option=com_ajax&plugin=updatepanel&group=ajax&format=json
 *   Header: X-UpdatePanel-Key: <secret_key>  (or Authorization: Bearer <key> or POST body "key")
 */
final class UpdatePanel extends CMSPlugin implements SubscriberInterface
{
    use DatabaseAwareTrait;

    private const PLUGIN_VERSION = '0.1.0-dev';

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
        ];
        $extensionUpdates = [];

        try {
            $db = $this->getDatabase();
            $query = $db->getQuery(true)
                ->select([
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
                ])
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
                    if (version_compare($newVersion, $seenExtensions[$extId]['new_version'], '<=')) {
                        continue;
                    }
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
                ];
            }

            $extensionUpdates = array_values($seenExtensions);
        } catch (\Throwable $e) {
            $app->setHeader('status', '500', true);
            $event->addResult([
                'ok' => false,
                'error' => 'database_error',
                'message' => 'Kunde inte läsa uppdateringstabellen: ' . $e->getMessage(),
            ]);
            return;
        }

        $event->addResult([
            'ok' => true,
            'plugin_version' => self::PLUGIN_VERSION,
            'site_name' => (string) $app->get('sitename', ''),
            'php_version' => PHP_VERSION,
            'checked_at' => gmdate('c'),
            'warning' => $warning,
            'core' => $coreUpdate,
            'extensions' => $extensionUpdates,
            'total_updates' => ($coreUpdate['update_available'] ? 1 : 0) + count($extensionUpdates),
        ]);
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
