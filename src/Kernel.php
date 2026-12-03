<?php
namespace App;

use Symfony\Bundle\FrameworkBundle\FrameworkBundle;
use Symfony\Bundle\FrameworkBundle\Kernel\MicroKernelTrait;
use Symfony\Component\DependencyInjection\Loader\Configurator\ContainerConfigurator;
use Symfony\Component\HttpKernel\Kernel as BaseKernel;
use Symfony\Component\Routing\Loader\Configurator\RoutingConfigurator;

final class Kernel extends BaseKernel
{
    use MicroKernelTrait;

    public function registerBundles(): iterable
    {
        yield new FrameworkBundle();
        yield new \Symfony\Bundle\TwigBundle\TwigBundle();
        yield new \Symfony\UX\StimulusBundle\StimulusBundle();
        yield new \Survos\Kit\SurvosKitBundle();
        yield new \Survos\AiChatBundle\SurvosAiChatBundle();
    }

    protected function configureContainer(ContainerConfigurator $container): void
    {
        $container->extension('framework', ['http_method_override' => false, 'session' => ['enabled' => true, 'cookie_samesite' => 'lax'], 'csrf_protection' => true]);
        $container->extension('twig', ['default_path' => '%kernel.project_dir%/templates']);
        $container->services()->set(Ask::class)->autowire()->public();
        $container->services()->set(Controller::class)->public();
    }

    protected function configureRoutes(RoutingConfigurator $routes): void
    {
        $routes->import(__DIR__.'/Controller.php', 'attribute');
        $routes->import(__DIR__.'/Ask.php', 'attribute');
    }
}
