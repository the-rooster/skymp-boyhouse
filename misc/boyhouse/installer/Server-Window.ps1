function New-ServerWindow($State, [switch]$Configure) {
    Add-Type -AssemblyName PresentationFramework
    [xml]$markup = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="Boyhouse Multiplayer" Width="546" MinWidth="430" SizeToContent="Height" ResizeMode="CanMinimize"
        WindowStartupLocation="CenterScreen" Background="#202522" Foreground="#F1EEE4"
        FontFamily="Segoe UI" FontSize="14" UseLayoutRounding="True">
  <Window.Resources>
    <Style TargetType="Label">
      <Setter Property="Foreground" Value="#EEEADD"/><Setter Property="Padding" Value="0,0,0,5"/>
    </Style>
    <Style TargetType="TextBox">
      <Setter Property="Padding" Value="9,6"/><Setter Property="Background" Value="#FAF8F0"/>
      <Setter Property="Foreground" Value="#19221F"/><Setter Property="VerticalContentAlignment" Value="Center"/>
    </Style>
    <Style TargetType="Button">
      <Setter Property="MinWidth" Value="94"/><Setter Property="Padding" Value="12,7"/>
      <Setter Property="Margin" Value="8,0,0,0"/>
    </Style>
  </Window.Resources>
  <StackPanel Margin="28,23,28,24">
    <TextBlock Text="Boyhouse Multiplayer" FontFamily="Georgia" FontSize="30" Foreground="#EBCB92"/>
    <Separator Margin="0,14,0,20" Background="#71796C"/>
    <Label Content="_Destination" Target="{Binding ElementName=Destination}"/>
    <ComboBox x:Name="Destination" SelectedValuePath="Tag" Padding="8,5">
      <ComboBoxItem Tag="boyhouse" Content="Boyhouse"/>
      <ComboBoxItem Tag="custom" Content="Custom server"/>
    </ComboBox>
    <StackPanel x:Name="EndpointFields" Margin="0,16,0,0">
    <Grid>
      <Grid.ColumnDefinitions><ColumnDefinition Width="*"/><ColumnDefinition Width="12"/><ColumnDefinition Width="112"/></Grid.ColumnDefinitions>
      <StackPanel>
        <Label Content="_Server hostname or IP" Target="{Binding ElementName=ServerHost}"/>
        <TextBox x:Name="ServerHost"/>
      </StackPanel>
      <StackPanel Grid.Column="2">
        <Label Content="_UDP port" Target="{Binding ElementName=GamePort}"/>
        <TextBox x:Name="GamePort"/>
      </StackPanel>
    </Grid>
    <Label Content="HTTP _manifest base URL (optional)" Target="{Binding ElementName=ManifestUrl}" Margin="0,16,0,0"/>
    <TextBox x:Name="ManifestUrl"/>
    </StackPanel>
    <TextBlock x:Name="Hint" Foreground="#CBCDC1" TextWrapping="Wrap" Margin="0,7,0,0"/>
    <Label Content="Server _password (leave blank for open servers)" Target="{Binding ElementName=ServerPassword}" Margin="0,16,0,0"/>
    <DockPanel>
      <Button x:Name="CopyPassword" DockPanel.Dock="Right" Content="Copy" ToolTip="Copy this server's password"/>
      <PasswordBox x:Name="ServerPassword" Padding="9,6"/>
    </DockPanel>
    <TextBlock x:Name="ErrorText" Foreground="#FFBCAC" TextWrapping="Wrap" Visibility="Collapsed" Margin="0,10,0,0"/>
    <TextBlock x:Name="JoinHint" Foreground="#EEEADD" TextWrapping="Wrap" Margin="0,16,0,0" Text="Wait at Skyrim's main menu for the Boyhouse party lobby. Invite friends or ready up solo."/>
    <StackPanel Orientation="Horizontal" HorizontalAlignment="Right" Margin="0,23,0,0">
      <Button x:Name="CancelButton" Content="Cancel" IsCancel="True"/>
      <Button x:Name="SaveButton" Content="Save"/>
      <Button x:Name="PlayButton" Content="Save and play" Background="#EBCB92" Foreground="#1C2420"/>
    </StackPanel>
  </StackPanel>
</Window>
'@
    $reader = New-Object System.Xml.XmlNodeReader $markup
    try { $window = [Windows.Markup.XamlReader]::Load($reader) } finally { $reader.Close() }
    $hostname = $window.FindName('ServerHost')
    $port = $window.FindName('GamePort')
    $manifest = $window.FindName('ManifestUrl')
    $hint = $window.FindName('Hint')
    $errorText = $window.FindName('ErrorText')
    $save = $window.FindName('SaveButton')
    $play = $window.FindName('PlayButton')
    $destination = $window.FindName('Destination')
    $fields = $window.FindName('EndpointFields')
    $join = $window.FindName('JoinHint')
    $server = Get-BoyhouseServer
    $initial = Get-ProfileDestination $State
    $custom = [pscustomobject]@{serverHost='';serverPort='7777';serverHttpUrl=''}
    if ($State.PSObject.Properties['customServer'] -and $State.customServer) {
        $custom.serverHost = [string]$State.customServer.serverHost
        $custom.serverPort = [string]$State.customServer.serverPort
        $custom.serverHttpUrl = [string]$State.customServer.serverHttpUrl
    }
    if ($initial -eq 'custom') {
        $custom.serverHost = [string]$State.serverHost
        $custom.serverPort = [string]$State.serverPort
        $custom.serverHttpUrl = [string]$State.serverHttpUrl
    }
    $password = $window.FindName('ServerPassword')
    $copy = $window.FindName('CopyPassword')
    $copy.Add_Click({
        if ($password.Password) {
            try { [Windows.Clipboard]::SetText($password.Password) }
            catch { $errorText.Text = 'Clipboard busy. Try copying again.'; $errorText.Visibility = 'Visible' }
        }
    }.GetNewClosure())
    $mode = @{current=''; passwordKey=''}
    # Event closures run in their own PowerShell module after this function returns.
    $manifestAddress = (Get-Command Get-ManifestAddress -CommandType Function).ScriptBlock
    $setServer = (Get-Command Set-ProfileServer -CommandType Function).ScriptBlock
    $passwordKey = (Get-Command Get-ServerPasswordKey -CommandType Function).ScriptBlock
    $loadPassword = (Get-Command Get-SavedServerPassword -CommandType Function).ScriptBlock
    $refresh = {
        $errorText.Visibility = 'Collapsed'
        $key = & $passwordKey $hostname.Text $port.Text
        if ($key -ne $mode.passwordKey) {
            $mode.passwordKey = $key
            $password.Password = & $loadPassword $State $key
        }
        if ($mode.current -ne 'custom') {
            $hint.Text = "$($server.serverHost)   UDP $($server.serverPort)"
            return
        }
        $parsed = 0
        $hint.Text = if ($manifest.Text.Trim()) { 'Using the manifest URL entered above.' }
        elseif (!$hostname.Text.Trim() -or ![int]::TryParse($port.Text, [ref]$parsed) -or $parsed -lt 1 -or $parsed -gt 65535) {
            'Enter the server hostname and UDP port supplied by your host.'
        } elseif ($parsed -eq 65535) { 'Enter the manifest base URL supplied by your host for this port.' }
        else { 'Automatic URL: ' + (& $manifestAddress $hostname.Text.Trim() $parsed '') }
    }.GetNewClosure()
    foreach ($field in @($hostname,$port,$manifest)) { $field.Add_TextChanged($refresh) }
    $select = {
        param($sender, $eventArgs)
        if (!$eventArgs.AddedItems.Count) { return }
        $next = [string]$eventArgs.AddedItems[0].Tag
        if ($mode.current -eq 'custom') {
            $custom.serverHost = $hostname.Text
            $custom.serverPort = $port.Text
            $custom.serverHttpUrl = $manifest.Text
        }
        $mode.current = $next
        if ($next -eq 'custom') {
            $fields.Visibility = 'Visible'
            $hostname.Text = $custom.serverHost
            $port.Text = $custom.serverPort
            $manifest.Text = $custom.serverHttpUrl
            $join.Text = 'Wait at the main menu for the server lobby.'
        } else {
            $fields.Visibility = 'Collapsed'
            $hostname.Text = $server.serverHost
            $port.Text = [string]$server.serverPort
            $manifest.Text = ''
            $join.Text = 'Meet your party in the lobby or play solo. Returning characters resume their campaign.'
        }
        & $refresh
    }.GetNewClosure()
    $destination.Add_SelectionChanged($select)
    $destination.SelectedValue = $initial
    $submit = {
        param($sender, $eventArgs)
        try {
            if (!$hostname.Text.Trim()) { throw 'Enter the server hostname or IP address.' }
            $parsed = 0
            if (![int]::TryParse($port.Text, [ref]$parsed)) { throw 'Enter a whole number from 1 to 65535 for the UDP port.' }
            $choice = [pscustomobject]@{serverHost=''; serverPort=0; serverHttpUrl=''; serverDestination=$mode.current; play=($sender -eq $play); customServer=$null}
            & $setServer $choice $hostname.Text $parsed $manifest.Text.Trim()
            if ($password.Password -match '[\x00\r\n]' -or [Text.Encoding]::UTF8.GetByteCount($password.Password) -gt 253) {
                throw 'Use a single-line password of at most 253 UTF-8 bytes.'
            }
            $choice | Add-Member NoteProperty password $password.SecurePassword
            # Keep the saved custom endpoint when the player visits Boyhouse.
            $remember = [pscustomobject]@{serverHost='';serverPort=0;serverHttpUrl=''}
            if ($mode.current -eq 'custom') {
                & $setServer $remember $choice.serverHost $choice.serverPort $choice.serverHttpUrl
                $choice.customServer = $remember
            } elseif ($custom.serverHost.Trim()) {
                try {
                    & $setServer $remember $custom.serverHost ([int]$custom.serverPort) $custom.serverHttpUrl.Trim()
                    $choice.customServer = $remember
                } catch { } # Keep the last saved custom endpoint if a draft was incomplete.
            }
            $window.Tag = $choice
            $window.Close()
        } catch {
            $errorText.Text = $_.Exception.Message
            $errorText.Visibility = 'Visible'
        }
    }.GetNewClosure()
    $save.Add_Click($submit)
    $play.Add_Click($submit)
    if ($Configure) {
        $window.FindName('JoinHint').Visibility = 'Collapsed'
        $play.Visibility = 'Collapsed'
        $save.IsDefault = $true
    } else { $play.IsDefault = $true }
    [Windows.Input.FocusManager]::SetFocusedElement($window, $destination)
    return $window
}
