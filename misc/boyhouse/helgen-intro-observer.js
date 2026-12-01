/* Optional Skyrim Platform observer for comparing a stock MQ101 run and a party run.
 * Put it in Data/Platform/Plugins in a disposable profile with subtitles enabled. */
(() => {
  const sp = skyrimPlatform;
  const log = (kind, value) => sp.writeLogs('BoyhouseIntroComparison', String(Date.now()), kind, JSON.stringify(value));
  let lastSubtitle = '', nextSubtitle = 0, frames = [];
  sp.on('menuOpen', event => {
    if (event.name === 'RaceSex Menu') log('open', event.name);
  });
  sp.on('update', () => {
    if (!sp.Ui.isMenuOpen('HUD Menu') || sp.Ui.isMenuOpen('Loading Menu')) return;
    const quest = sp.Quest.from(sp.Game.getFormEx(0x3372b));
    if (!quest || !quest.isRunning()) return;
    const time = Date.now();
    if (time >= nextSubtitle) {
      nextSubtitle = time + 100;
      let line = '';
      for (const field of ['SubtitleTextHolder.SubtitleText.text', 'SubtitleTextHolder.SubtitleText.htmlText', 'SubtitleTextHolder.textField.text', 'SubtitleText.text', 'SubtitleTextHolder.text']) {
        const value = sp.Ui.getString('HUD Menu', '_root.HUDMovieBaseInstance.' + field);
        if (value && value !== 'undefined' && value !== 'null') { line = value; break; }
      }
      if (line !== lastSubtitle) { lastSubtitle = line; log('subtitle', line); }
    }
    if (quest.getCurrentStageID() >= 50) return;
    const cart = sp.ObjectReference.from(sp.Game.getFormEx(0xbb970));
    if (!cart?.is3DLoaded() || cart.getPositionX() < 21400 || cart.getPositionX() > 23200) return;
    const player = sp.Game.getPlayer();
    const horse = sp.ObjectReference.from(sp.Game.getFormEx(0xbb971));
    if (!player || !horse?.is3DLoaded() || player.getSitState() !== 3) return;
    const xyz = ref => [ref.getPositionX(), ref.getPositionY(), ref.getPositionZ()];
    const angles = ref => [ref.getAngleX(), ref.getAngleY(), ref.getAngleZ()];
    frames.push([time, ...xyz(player), ...xyz(cart), ...xyz(horse), ...angles(cart), ...angles(horse)]);
    if (frames.length === 20) { log('frame-window', frames); frames = []; }
  });
})();
