import {
  ggn as react, pnn as initReact, $fn as reactClient, wD as Button, ED as initButton,
  yb as Row, Sb as initRow, db as Block, fb as initBlock,
  tw as Switch, rw as initSwitch, ohn as hostMessages, xQt as initMessages,
  zun as Dialog, Vun as DialogContent, Wun as DialogPortal, Gun as DialogTitle, Hun as DialogDescription, Bun as DialogClose, qun as initDialog,
} from './app-shared-40678a67f0e3.js';
import {
  Bk as Section, Hk as initSection, Ow as Group, kw as initGroup,
  Gpn as Input, Kpn as Textarea, qpn as initInputs, VP as Select, HP as initSelect,
} from './app-initial-25361a10f2bf.js';

initReact(); initButton(); initRow(); initBlock(); initSwitch();
initSection(); initGroup(); initInputs(); initSelect(); initMessages();
initDialog();
const React = react();
const h = React.createElement;
export const createRoot = element => reactClient().createRoot(element);
function navigateSettings() {
  hostMessages.dispatchHostMessage({ type: 'navigate-to-route', path: '/settings/axhub' });
}
export { React, h, Section, Group, Block, Row, Button, Input, Textarea, Select, Switch, Dialog, DialogContent, DialogPortal, DialogTitle, DialogDescription, DialogClose, navigateSettings };
