import AppKit
import CoreGraphics
import Foundation

let destination = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
func c(_ hex: UInt32, _ alpha: CGFloat = 1) -> CGColor {
    CGColor(srgbRed: CGFloat((hex >> 16) & 255) / 255, green: CGFloat((hex >> 8) & 255) / 255,
            blue: CGFloat(hex & 255) / 255, alpha: alpha)
}
func rect(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat, _ r: CGFloat) -> CGPath {
    CGPath(roundedRect: CGRect(x:x,y:y,width:w,height:h), cornerWidth:r, cornerHeight:r, transform:nil)
}
func solid(_ g: CGContext, _ path: CGPath, _ color: CGColor) {
    g.addPath(path); g.setFillColor(color); g.fillPath()
}
func stroke(_ g: CGContext, _ path: CGPath, _ color: CGColor, _ width: CGFloat) {
    g.addPath(path); g.setStrokeColor(color); g.setLineWidth(width); g.strokePath()
}
func grad(_ cs: [CGColor]) -> CGGradient {
    CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB), colors: cs as CFArray, locations: nil)!
}
func fillGradient(_ g: CGContext, _ clip: CGPath, _ colors: [CGColor], _ a: CGPoint, _ b: CGPoint) {
    g.saveGState(); g.addPath(clip); g.clip()
    g.drawLinearGradient(grad(colors), start:a, end:b, options:[.drawsBeforeStartLocation,.drawsAfterEndLocation])
    g.restoreGState()
}
func poly(_ pts: [CGPoint]) -> CGPath {
    let p = CGMutablePath(); p.addLines(between: pts); p.closeSubpath(); return p
}
func point(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x:x,y:y) }
func circle(_ x: CGFloat, _ y: CGFloat, _ d: CGFloat) -> CGPath {
    CGPath(ellipseIn: CGRect(x:x,y:y,width:d,height:d), transform:nil)
}
func drawable(_ size: Int) -> NSBitmapImageRep {
    let g = CGContext(data:nil,width:size,height:size,bitsPerComponent:8,bytesPerRow:size*4,
                      space:CGColorSpace(name:CGColorSpace.sRGB)!,
                      bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue)!
    g.scaleBy(x:CGFloat(size)/1024,y:CGFloat(size)/1024)
    let tile = rect(95,95,834,834,198)
    g.saveGState()
    g.setShadow(offset:CGSize(width:0,height:-14),blur:41,color:c(0x030B1B,0.4))
    solid(g,tile,c(0x0A1B34)); g.restoreGState()
    fillGradient(g,tile,[c(0x15476C),c(0x102E50),c(0x091830)],point(191,927),point(815,126))
    g.saveGState(); g.addPath(tile); g.clip()
    g.drawRadialGradient(grad([c(0x25ACCB,0.34),c(0x1F7CA8,0.01)]),startCenter:point(629,687),
                         startRadius:20,endCenter:point(615,620),endRadius:470,options:[.drawsAfterEndLocation])
    g.restoreGState()
    stroke(g,tile,c(0x87D9F0,0.30),5)
    let back = rect(248,283,321,407,49)
    g.saveGState()
    g.translateBy(x: -31, y: 38)
    g.rotate(by: CGFloat(0.15))
    solid(g,back,c(0x296387))
    stroke(g,back,c(0x92D9F2,0.52),9)
    g.restoreGState()
    let front = rect(268,268,324,420,48)
    g.saveGState()
    g.setShadow(offset:CGSize(width:0,height:-12),blur:34,color:c(0x020A1A,0.42))
    solid(g,front,c(0x276989))
    g.restoreGState()
    fillGradient(g,front,[c(0x51ABC2),c(0x214F72)],point(290,690),point(574,282))
    stroke(g,front,c(0x98E3EE,0.65),7)
    solid(g,rect(320,587,154,27,13),c(0xBDEEF2,0.9))
    solid(g,rect(320,521,104,20,10),c(0x97D9E8,0.65))
    solid(g,rect(320,467,80,20,10),c(0x97D9E8,0.47))
    let rim = circle(432,375,365)
    g.saveGState()
    g.setShadow(offset:CGSize(width:0,height:-10),blur:35,color:c(0x020A19,0.65))
    solid(g,rim,c(0x112841)); g.restoreGState()
    fillGradient(g,rim,[c(0x1C4963),c(0x0B2138)],point(470,732),point(780,385))
    stroke(g,rim,c(0x71D6E3,0.90),15)
    let needle = poly([point(719,663),point(647,493),point(605,530),point(554,545)])
    fillGradient(g,needle,[c(0xE7FFF8),c(0x54E7DC)],point(700,652),point(592,516))
    solid(g,poly([point(605,530),point(578,457),point(647,493)]),c(0x51A8C2))
    solid(g,circle(604,414,21),c(0x73D5E4,0.45))
    return NSBitmapImageRep(cgImage:g.makeImage()!)
}
let sizes: [(Int,String)] = [(16,"16x16"),(32,"16x16@2x"),(32,"32x32"),(64,"32x32@2x"),
                            (128,"128x128"),(256,"128x128@2x"),(256,"256x256"),(512,"256x256@2x"),
                            (512,"512x512"),(1024,"512x512@2x")]
for (size,name) in sizes {
    try drawable(size).representation(using:.png,properties:[:])!.write(to:destination.appendingPathComponent("icon_\(name).png"))
}
