import { ObjectReference, Game, FormType, TextureSet, NetImmerse } from "skyrimPlatform";
import { Inventory, applyInventory } from "../sync/inventory";
import { logError, logTrace } from "../logging";
import { SpApiInteractor } from '../services/spApiInteractor';
import { FormTypeEx } from '../extensions/formTypeEx';
import { NativeReferenceOperationService } from '../services/services/nativeReferenceOperationService';
import { SetNodeScaleEntry, SetNodeTextureSetEntry } from "src/services/messages/createActorMessage";

// For 0xff000000+ used from FormView
// For objects from master files used directly from remoteServer.ts
export class ModelApplyUtils {
  private static get operations(): NativeReferenceOperationService {
    return SpApiInteractor.getControllerInstance().lookupListener(NativeReferenceOperationService);
  }

  static applyModelInventory(refr: ObjectReference, inventory: Inventory) {
    applyInventory(refr, inventory, false, true);
  }

  static applyModelIsOpen(refr: ObjectReference, isOpen: boolean) {
    refr.setOpen(isOpen);

    // See also objectReferenceEx.ts
    const caveGSecretDoor01 = 0x6f703;

    // TODO: add more activators to support more cells
    const parentActivatorId = 0x460ca;

    if (refr.getBaseObject()?.getFormID() === caveGSecretDoor01) {
      const openOrOpening = [1, 2].includes(refr.getOpenState());
      if (openOrOpening) {
        if (!isOpen) {
          refr.activate(ObjectReference.from(Game.getForm(parentActivatorId)), false);
        }
      }
      if (!openOrOpening) {
        if (isOpen) {
          refr.activate(ObjectReference.from(Game.getForm(parentActivatorId)), false);
        }
      }
    }
  }

  static applyModelIsDisabled(refr: ObjectReference, disabled: boolean, current: () => boolean = () => true): void {
    this.operations.submit(refr.getFormID(), 'visibility', current, [reference => {
      if (reference.isDisabled() !== disabled) return disabled ? reference.disable(false) : reference.enable(false);
    }, reference => {
      if (reference.isDisabled() !== disabled) throw Error('Native visibility did not reach the requested state');
    }]);
  }

  static applyModelIsHarvested(refr: ObjectReference, state: boolean | undefined, current: () => boolean = () => true): void {
    // A baseline omits false. Only plants and loose pickup items have a default
    // harvest state. Other references can have visibility controlled by a quest.
    const type = refr.getBaseObject()?.getType();
    const plant = type === FormType.Tree || type === FormType.Flora;
    if (state === undefined && !plant && (type === undefined || !FormTypeEx.isItem(type))) return;
    // Loose pickups represent harvesting by hiding their reference. An
    // unharvested XESP child still follows its parent's enable state.
    const parentControlled = !!refr.getEnableParent();
    if (!plant && state !== true && parentControlled) return;
    const harvested = state === true;
    let refresh = false, expectedDisabled = false;
    this.operations.submit(refr.getFormID(), 'harvest', current, [reference => {
      expectedDisabled = reference.isDisabled();
      if (plant) {
        if (reference.isHarvested() === harvested) return;
        reference.setHarvested(harvested);
        // Refresh the model without triggering a nearby NPC's activation
        // scripts or changing a reference that was already disabled.
        if (!parentControlled && !reference.isDisabled()) { refresh = true; return reference.disable(false); }
      } else if (reference.isDisabled() !== harvested) {
        return harvested ? reference.disable(false) : reference.enable(false);
      }
    }, reference => {
      if (refresh) {
        if (!reference.isDisabled()) throw Error('Harvest refresh disable did not complete');
        return reference.enable(false);
      }
    }, reference => {
      const disabled = reference.isDisabled();
      if (plant ? reference.isHarvested() !== harvested || (!parentControlled && disabled !== expectedDisabled) : disabled !== harvested) {
        const parent = reference.getEnableParent();
        throw Error('Native harvest did not reach the requested state for 0x' + reference.getFormID().toString(16) +
          ' (base 0x' + reference.getBaseObject()?.getFormID().toString(16) + ', harvested=' + harvested +
          ', disabled=' + disabled + ', enable parent=' + (parent ? '0x' + parent.getFormID().toString(16) : 'none') + ')');
      }
    }]);
  }

  static applyModelNodeTextureSet(refr: ObjectReference, setNodeTextureSet?: SetNodeTextureSetEntry[]) {
    if (setNodeTextureSet) {
      setNodeTextureSet.forEach(element => {
        const firstPerson = false;

        const textureSet = TextureSet.from(Game.getFormEx(element.textureSetId));
        if (textureSet !== null) {
          NetImmerse.setNodeTextureSet(refr, element.nodeName, textureSet, firstPerson);
          logTrace("ModelApplyUtils", refr.getFormID().toString(16), `Applied texture set`, element.textureSetId.toString(16), `to`, element.nodeName);
        } else {
          logError("ModelApplyUtils", refr.getFormID().toString(16), `Failed to apply texture set`, element.textureSetId.toString(16), `to`, element.nodeName);
        }
      });
    }
  }

  static applyModelNodeScale(refr: ObjectReference, setNodeScale?: SetNodeScaleEntry[]) {
    if (setNodeScale) {
      setNodeScale.forEach(element => {
        const firstPerson = false;
        NetImmerse.setNodeScale(refr, element.nodeName, element.scale, firstPerson);
        logTrace("ModelApplyUtils", refr.getFormID().toString(16), `Applied node scale`, element.scale, `to`, element.nodeName);
      });
    }
  }
}
