import { Box, Button, Container, Heading, Image, Input, Stack, Text } from '@chakra-ui/react';
import { useCallback, useState } from 'react';
import { useRouteContext, useRouter } from '@tanstack/react-router';
import { ColorModeButton } from '../../ui/color_mode/color_mode_button.tsx';
import { useColorModeValue } from '../../ui/color_mode/use_color_mode_value.tsx';
import { outlineRule } from '../../ui/rule.ts';

export function LoginPage() {
  const logoSrc = useColorModeValue('/noemata-logo.svg', '/noemata-logo-white.svg');

  const context = useRouteContext({
    from: '/login',
  });

  const router = useRouter();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const login = useCallback(async () => {
    setIsSubmitting(true);
    setError(null);
    try {
      await context.auth.login(username, password);
      await router.navigate({ to: '/' });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Something went wrong while signing in.');
      setIsSubmitting(false);
    }
  }, [context.auth, router, username, password]);

  return (
    <Box minH="100dvh" position="relative" bg="bg" color="fg">
      <Box position="absolute" top="lg" right="lg">
        <ColorModeButton />
      </Box>
      <Box
        minH="100dvh"
        display="flex"
        alignItems="center"
        boxSizing="border-box"
        py={{ base: 'xl', md: '2xl' }}
      >
        <Container maxW="md">
          <Box display="flex" justifyContent="center" mb="2xl">
            <Image src={logoSrc} alt="Noemata" height="8" />
          </Box>
          <Box bg="bg.panel" {...outlineRule('border')} p="2xl">
            <Stack gap="xl">
              <Stack gap="sm" textAlign="center">
                <Heading size="lg">Welcome back</Heading>
                <Text color="fg.muted">Sign in to continue to Noemata.</Text>
              </Stack>
              <Stack
                as="form"
                gap="lg"
                onSubmit={(event) => {
                  event.preventDefault();
                  login();
                }}
              >
                <Stack gap="sm">
                  <Text textStyle="label">Username</Text>
                  <Input
                    type="text"
                    value={username}
                    disabled={isSubmitting}
                    onChange={(next) => {
                      setUsername(next.target.value);
                    }}
                    placeholder="admin"
                  />
                </Stack>
                <Stack gap="sm">
                  <Text textStyle="label">Password</Text>
                  <Input
                    type="password"
                    value={password}
                    disabled={isSubmitting}
                    onChange={(next) => {
                      setPassword(next.target.value);
                    }}
                    placeholder="••••••••"
                    autoComplete="current-password"
                  />
                </Stack>
                <Box minH="1lh" display="flex" alignItems="center">
                  {error ? (
                    <Text
                      role="alert"
                      textStyle="label"
                      color="fg.error"
                      animationStyle="overlay-in"
                    >
                      {error}
                    </Text>
                  ) : null}
                </Box>
                <Button
                  type="submit"
                  variant="primary"
                  size="lg"
                  width="full"
                  loading={isSubmitting}
                  loadingText="Signing in…"
                >
                  Sign in
                </Button>
              </Stack>
            </Stack>
          </Box>
        </Container>
      </Box>
    </Box>
  );
}
