import fs from 'node:fs'
import {promotionProfile,verifyInstallerAcceptance} from './lib/product-release.mjs'
const args=process.argv.slice(2)
if(![4,6].includes(args.length))throw Error('Expected WINDOWS_MANIFEST LINUX_MANIFEST RELEASE_TAG INSTALLER_ACCEPTANCE [WIN11_GUEST WIN11_CLEAN_RESULT]')
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'))
const windows=read(args[0])
verifyInstallerAcceptance(windows,read(args[3]),args[4]&&{guest:read(args[4]),clean:read(args[5])})
console.log(JSON.stringify(promotionProfile(windows,read(args[1]),args[2])))
