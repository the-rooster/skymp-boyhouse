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
    <TextBlock x:Name="Hint" Foreground="#CBCDC1" TextWrapping="Wrap" Margin="0,7,0,0"/>
    <TextBlock x:Name="ErrorText" Foreground="#FFBCAC" TextWrapping="Wrap" Visibility="Collapsed" Margin="0,10,0,0"/>
    <TextBlock x:Name="JoinHint" Foreground="#EEEADD" TextWrapping="Wrap" Margin="0,16,0,0" Text="At Skyrim's main menu, wait for multiplayer to connect. New starts the single-player intro."/>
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
    $hostname.Text = [string]$State.serverHost
    $port.Text = [string]$State.serverPort
    # Older launchers saved the generated URL as if it were an override.
    if ($State.serverHttpUrl -ne (Get-ManifestAddress $hostname.Text $State.serverPort '')) {
        $manifest.Text = [string]$State.serverHttpUrl
    }
    # Event closures run in their own PowerShell module after this function returns.
    $manifestAddress = (Get-Command Get-ManifestAddress -CommandType Function).ScriptBlock
    $setServer = (Get-Command Set-ProfileServer -CommandType Function).ScriptBlock
    $refresh = {
        $errorText.Visibility = 'Collapsed'
        $parsed = 0
        $hint.Text = if ($manifest.Text.Trim()) { 'Using the manifest URL entered above.' }
        elseif (!$hostname.Text.Trim() -or ![int]::TryParse($port.Text, [ref]$parsed) -or $parsed -lt 1 -or $parsed -gt 65535) {
            'Enter the server hostname and UDP port supplied by your host.'
        } elseif ($parsed -eq 65535) { 'Enter the manifest base URL supplied by your host for this port.' }
        else { 'Automatic URL: ' + (& $manifestAddress $hostname.Text.Trim() $parsed '') }
    }.GetNewClosure()
    foreach ($field in @($hostname,$port,$manifest)) { $field.Add_TextChanged($refresh) }
    & $refresh
    $submit = {
        param($sender, $eventArgs)
        try {
            if (!$hostname.Text.Trim()) { throw 'Enter the server hostname or IP address.' }
            $parsed = 0
            if (![int]::TryParse($port.Text, [ref]$parsed)) { throw 'Enter a whole number from 1 to 65535 for the UDP port.' }
            $choice = [pscustomobject]@{serverHost=''; serverPort=0; serverHttpUrl=''; play=($sender -eq $play)}
            & $setServer $choice $hostname.Text $parsed $manifest.Text.Trim()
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
    [Windows.Input.FocusManager]::SetFocusedElement($window, $hostname)
    return $window
}
