<?php

declare(strict_types=1);

defined('_JEXEC') or die;

use Joomla\CMS\Extension\PluginInterface;
use Joomla\CMS\Factory;
use Joomla\CMS\Plugin\PluginHelper;
use Joomla\Database\DatabaseInterface;
use Joomla\DI\Container;
use Joomla\DI\ServiceProviderInterface;
use Joomla\Event\DispatcherInterface;
use UpdatePanel\Plugin\Ajax\UpdatePanel\Extension\UpdatePanel;

return new class () implements ServiceProviderInterface {
    public function register(Container $container): void
    {
        $container->set(
            PluginInterface::class,
            static function (Container $container): UpdatePanel {
                $plugin = new UpdatePanel(
                    (array) PluginHelper::getPlugin('ajax', 'updatepanel')
                );

                $plugin->setApplication(Factory::getApplication());
                $plugin->setDatabase($container->get(DatabaseInterface::class));
                $plugin->setDispatcher($container->get(DispatcherInterface::class));

                return $plugin;
            }
        );
    }
};
