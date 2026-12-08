import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SettingsScreen } from '../../src/renderer/src/ui/screens/SettingsScreen';
import { makeService, renderWithService } from './helpers';
import type { Theme } from '../../src/renderer/src/App';

const defaultTheme: Theme = 'dark';

function renderSettings(
  serviceOverrides?: Parameters<typeof makeService>[0],
  onThemeChange?: (theme: Theme) => void,
): void {
  renderWithService(
    <SettingsScreen theme={defaultTheme} onThemeChange={onThemeChange ?? (() => undefined)} />,
    makeService(serviceOverrides),
  );
}

describe('SettingsScreen', () => {
  it('renders appearance, startup, connection and logging sections', async () => {
    renderSettings();
    expect(await screen.findByText('Appearance')).toBeInTheDocument();
    expect(screen.getByText('Server')).toBeInTheDocument();
    expect(screen.getByText('Startup')).toBeInTheDocument();
    expect(screen.getByText('Connection')).toBeInTheDocument();
    expect(screen.getByText('Logging')).toBeInTheDocument();
  });

  it('asks for the server address when none is configured, then shows it read-only', async () => {
    const user = userEvent.setup();
    const service = makeService();
    renderWithService(
      <SettingsScreen theme={defaultTheme} onThemeChange={() => undefined} />,
      service,
    );
    const input = await screen.findByLabelText(/server address/i);
    expect(input).not.toHaveAttribute('readonly');
    await user.type(input, 'https://print-api.example.com/api/agent/v1');
    await user.click(screen.getByRole('button', { name: /save server address/i }));

    // The read-only view replaces the form once the saved settings reload.
    await screen.findByRole('button', { name: /reset server address/i }, { timeout: 3000 });
    const shown = screen.getByLabelText(/server address/i);
    expect(shown).toHaveValue('https://print-api.example.com/api/agent/v1');
    expect(shown).toHaveAttribute('readonly');
    expect(screen.queryByRole('button', { name: /save server address/i })).not.toBeInTheDocument();
    await expect(service.getSettings()).resolves.toMatchObject({
      apiBaseUrl: 'https://print-api.example.com/api/agent/v1',
    });
  });

  it('shows a configured address read-only and resets it after confirmation', async () => {
    const user = userEvent.setup();
    let stored: string | null = 'https://print-api.example.com/api/agent/v1';
    const current = () =>
      Promise.resolve({
        apiBaseUrl: stored,
        launchAtLogin: false,
        startMinimized: true,
        logLevel: 'info' as const,
      });
    const setApiBaseUrl = vi.fn((url: string | null) => {
      stored = url;
      return current();
    });
    renderSettings({ getSettings: current, setApiBaseUrl });

    const shown = await screen.findByDisplayValue(
      'https://print-api.example.com/api/agent/v1',
      undefined,
      { timeout: 3000 },
    );
    expect(shown).toHaveAttribute('readonly');

    await user.click(screen.getByRole('button', { name: /reset server address/i }));
    expect(await screen.findByText(/reset the server address\?/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /reset and unpair/i }));

    await waitFor(() => {
      expect(setApiBaseUrl).toHaveBeenCalledWith(null);
    });
    // Back to the entry state: the editable form returns.
    expect(
      await screen.findByRole('button', { name: /save server address/i }, { timeout: 3000 }),
    ).toBeInTheDocument();
  });

  it('shows the validation error when the address is rejected', async () => {
    const user = userEvent.setup();
    renderSettings({
      setApiBaseUrl: () =>
        Promise.reject(new Error('invalid_server_url: The server address must start with https://.')),
    });
    await user.type(await screen.findByLabelText(/server address/i), 'http://print-api.test');
    await user.click(screen.getByRole('button', { name: /save server address/i }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('must start with https://');
  });

  it('shows the rejection without the IPC wrapper or the machine code', async () => {
    const user = userEvent.setup();
    renderSettings({
      setApiBaseUrl: () =>
        Promise.reject(
          new Error(
            "Error invoking remote method 'settings:set-api-base-url': Error: invalid_server_url: The server address must start with https:// — plain http:// is not allowed.",
          ),
        ),
    });
    await user.type(await screen.findByLabelText(/server address/i), 'http://print-api.test');
    await user.click(screen.getByRole('button', { name: /save server address/i }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      'The server address must start with https:// — plain http:// is not allowed.',
    );
    expect(alert.textContent).not.toContain('invoking remote method');
    expect(alert.textContent).not.toContain('invalid_server_url');
  });

  it('falls back to a plain sentence for unexpected failures', async () => {
    const user = userEvent.setup();
    renderSettings({
      setApiBaseUrl: () =>
        Promise.reject(new Error('internal_error: [{"code":"too_big","maximum":2048}]')),
    });
    await user.type(await screen.findByLabelText(/server address/i), 'https://print-api.test/v1');
    await user.click(screen.getByRole('button', { name: /save server address/i }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not save the server address. Check it and try again.');
    expect(alert.textContent).not.toContain('too_big');
  });

  it('tests the typed address without saving or pairing', async () => {
    const user = userEvent.setup();
    const service = makeService();
    const testApiBaseUrl = vi.fn(() =>
      Promise.resolve({ ok: true, detail: 'Reached the agent API in 42 ms.' }),
    );
    Object.assign(service, { testApiBaseUrl });
    renderWithService(
      <SettingsScreen theme={defaultTheme} onThemeChange={() => undefined} />,
      service,
    );
    await user.type(
      await screen.findByLabelText(/server address/i),
      'https://print-api.example.com/api/agent/v1',
    );
    await user.click(screen.getByRole('button', { name: /test connection/i }));
    expect(testApiBaseUrl).toHaveBeenCalledWith('https://print-api.example.com/api/agent/v1');
    expect(await screen.findByText(/reached the agent api/i)).toBeInTheDocument();
    // The probe is read-only: the entry form is still the state.
    await expect(service.getSettings()).resolves.toMatchObject({ apiBaseUrl: null });
    expect(screen.getByRole('button', { name: /save server address/i })).toBeInTheDocument();
  });

  it('reports an unreachable address without saving it', async () => {
    const user = userEvent.setup();
    const service = makeService();
    Object.assign(service, {
      testApiBaseUrl: () =>
        Promise.resolve({ ok: false, detail: 'The server name did not resolve.' }),
    });
    renderWithService(
      <SettingsScreen theme={defaultTheme} onThemeChange={() => undefined} />,
      service,
    );
    await user.type(await screen.findByLabelText(/server address/i), 'https://typo.example.com/v1');
    await user.click(screen.getByRole('button', { name: /test connection/i }));
    expect(await screen.findByText(/did not resolve/i)).toBeInTheDocument();
    await expect(service.getSettings()).resolves.toMatchObject({ apiBaseUrl: null });
  });

  it('tests the saved address from the read-only view', async () => {
    const user = userEvent.setup();
    const testApiBaseUrl = vi.fn(() =>
      Promise.resolve({ ok: true, detail: 'Reached the agent API in 42 ms.' }),
    );
    renderSettings({
      getSettings: () =>
        Promise.resolve({
          apiBaseUrl: 'https://print-api.example.com/api/agent/v1',
          launchAtLogin: false,
          startMinimized: true,
          logLevel: 'info' as const,
        }),
      testApiBaseUrl,
    });
    await screen.findByRole('button', { name: /reset server address/i }, { timeout: 3000 });
    await user.click(screen.getByRole('button', { name: /test connection/i }));
    expect(testApiBaseUrl).toHaveBeenCalledWith('https://print-api.example.com/api/agent/v1');
    expect(await screen.findByText(/reached the agent api/i)).toBeInTheDocument();
  });

  it('toggles the dark-theme switch through onThemeChange', async () => {
    const user = userEvent.setup();
    const onThemeChange = vi.fn();
    renderSettings(undefined, onThemeChange);
    await user.click(await screen.findByRole('checkbox', { name: /dark theme/i }));
    expect(onThemeChange).toHaveBeenCalledWith('light');
  });

  it('applies the launch-at-login toggle through the service', async () => {
    const user = userEvent.setup();
    const updateSettings = vi.fn((patch: { launchAtLogin?: boolean }) =>
      Promise.resolve({
        apiBaseUrl: null,
        launchAtLogin: patch.launchAtLogin ?? false,
        startMinimized: true,
        logLevel: 'info' as const,
      }),
    );
    renderSettings({ updateSettings });
    await screen.findByText('Startup');
    const switches = screen.getAllByRole('checkbox');
    expect(switches).toHaveLength(3);
    await user.click(screen.getByRole('checkbox', { name: /when I log in/i }));
    await waitFor(() => {
      expect(updateSettings).toHaveBeenCalledWith({ launchAtLogin: true });
    });
    expect(await screen.findByText(/settings saved/i)).toBeInTheDocument();
  });

  it('changes the log level via the select', async () => {
    const user = userEvent.setup();
    const updateSettings = vi.fn(() =>
      Promise.resolve({
        apiBaseUrl: null,
        launchAtLogin: false,
        startMinimized: true,
        logLevel: 'warn' as const,
      }),
    );
    renderSettings({ updateSettings });
    await user.selectOptions(await screen.findByRole('combobox'), 'warn');
    await waitFor(() => {
      expect(updateSettings).toHaveBeenCalledWith({ logLevel: 'warn' });
    });
  });

  it('persists the start-minimized toggle through the service', async () => {
    const user = userEvent.setup();
    const service = makeService();
    renderWithService(
      <SettingsScreen theme={defaultTheme} onThemeChange={() => undefined} />,
      service,
    );
    await screen.findByText('Startup');
    await user.click(screen.getByRole('checkbox', { name: /minimized/i }));
    await waitFor(async () => {
      await expect(service.getSettings()).resolves.toMatchObject({ startMinimized: false });
    });
  });

  it('shows an error banner when saving fails', async () => {
    const user = userEvent.setup();
    renderSettings({
      updateSettings: () => Promise.reject(new Error('disk full')),
    });
    await screen.findByText('Startup');
    await user.click(screen.getByRole('checkbox', { name: /when I log in/i }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('disk full');
  });

  it('does not render a diagnostics card (diagnostics lives in the sidebar)', async () => {
    renderSettings();
    await screen.findByText('Appearance');
    expect(screen.queryByText('Diagnostics')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /open diagnostics/i })).not.toBeInTheDocument();
  });
});
