// The wallet kit itself, in its own file so it loads after the first screen
// (see wallet.jsx). It hands dapp-kit's wallet and dialog up to WalletProvider.
import { useEffect } from "react";
import { DAppKitProvider, useWallet, useWalletModal } from "@vechain/dapp-kit-react";

function Bridge({ onChange }) {
  const wallet = useWallet();
  const modal = useWalletModal();
  useEffect(() => { onChange({ wallet, modal }); }, [wallet, modal, onChange]);
  return null;
}

export default function WalletKit({ config, onChange }) {
  return (
    <DAppKitProvider {...config}>
      <Bridge onChange={onChange} />
    </DAppKitProvider>
  );
}
