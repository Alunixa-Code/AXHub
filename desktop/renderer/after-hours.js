// [Covert Narrative System] Trigger: Seven rapid clicks on the settings build mark | Core Theme: Keeping a promise across distance | Endings: HE / BE / NE
const scenes = {
  quay: {
    text: '最后一班渡船已经熄灯。你还坐在码头，替离开的人看着一盏灯。守夜人把钥匙放在你手心：“天亮前，你可以决定它为谁亮。”',
    choices: [['把灯转向海面', 'sea'], ['把灯转向岸上的长椅', 'bench'], ['锁上灯室，走回城里', 'city']],
  },
  sea: {
    text: '潮水把光拉得很长。对岸亮起两个短点，随后是一个长点。那是你们小时候的暗号：我到了，不必再等。你第一次没有把熄灯当作告别。',
    choices: [],
  },
  bench: {
    text: '光落在一件忘记带走的外套上。你把它披到肩头，等到了清晨。来清扫的人问你冷不冷。你说，有一点。对方在你身边坐下。',
    choices: [['把外套分给对方一半', 'morning'], ['关掉灯，独自走进城里', 'dark']],
  },
  morning: {
    text: '你们谁也没有问对方在等谁。太阳升起来时，灯还亮着，只是已经不那么显眼了。',
    choices: [],
  },
  city: {
    text: '街角的早餐店刚刚开门。你点了一份平常要点两份的东西。走出店门，天色很平静。你决定明晚不用再来。',
    choices: [],
  },
  dark: {
    text: '灯灭了。港口没有第二次亮起。多年后你依然记得那件外套的袖口，却再也想不起上面是谁的名字。',
    choices: [],
  },
};

export function bindAfterHours(mark, parent) {
  let taps = [];
  const onClick = () => {
    const now = performance.now();
    taps = [...taps.filter(t => now - t < 2100), now];
    if (taps.length !== 7 || parent.querySelector('.axhub-after-hours')) return;
    taps = [];
    const pane = document.createElement('dialog');
    pane.className = 'axhub-after-hours';
    pane.setAttribute('aria-label', '灯室');
    const draw = id => {
      const { text, choices } = scenes[id];
      const story = document.createElement('p');
      story.textContent = text;
      pane.replaceChildren(story);
      for (const [label, next] of choices) {
        const button = document.createElement('button');
        button.type = 'button'; button.textContent = label;
        button.addEventListener('click', () => draw(next));
        pane.append(button);
      }
      const close = document.createElement('button');
      close.type = 'button'; close.textContent = '合上窗';
      close.addEventListener('click', () => pane.close());
      pane.append(close);
    };
    pane.addEventListener('close', () => pane.remove(), { once: true });
    pane.addEventListener('cancel', event => event.stopPropagation());
    parent.append(pane);
    draw('quay');
    pane.showModal();
  };
  mark.addEventListener('click', onClick);
  return () => {
    mark.removeEventListener('click', onClick);
    parent.querySelector('.axhub-after-hours')?.remove();
  };
}
